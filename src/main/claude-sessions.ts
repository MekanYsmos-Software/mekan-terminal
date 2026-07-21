import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { ClaudeSession, ClaudeStatus } from '@shared/types';
import { canonicalPath } from '@shared/path-normalize';

const execFileAsync = promisify(execFile);

const POLL_MS = 1000;
const WSL_DISCOVERY_TIMEOUT_MS = 3000;
const ROOT_SCAN_TIMEOUT_MS = 2500;
const VALID_STATUSES: ClaudeStatus[] = ['idle', 'busy', 'waiting', 'shell'];

let cachedRoots: Promise<string[]> | null = null;

/**
 * Resolves to `fallback` if `work` has not settled in time. A root on a
 * sleeping 9P mount can hang indefinitely; without this the scan would never
 * settle and every terminal would freeze on its last reported status.
 */
function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}
let timer: ReturnType<typeof setInterval> | null = null;
let scanInFlight = false;
let generation = 0;

interface TitleCacheEntry {
  transcriptPath: string;
  mtimeMs: number;
  title: string | null;
}

/**
 * Resolved ai-title per sessionId, invalidated by the transcript's mtime.
 * A title is generated once and never changes, so once we've read it (or
 * confirmed it isn't there yet) for a given mtime, there's no need to
 * re-read the transcript until that mtime moves.
 */
const titleCache = new Map<string, TitleCacheEntry>();

/**
 * A `.claude` directory per place Claude Code might run from. Windows comes
 * from the Electron process itself; WSL distros are discovered, never hardcoded.
 */
async function discoverRootsUncached(): Promise<string[]> {
  const roots = [path.join(os.homedir(), '.claude')];

  try {
    // wsl.exe writes UTF-16LE.
    const { stdout: raw } = await execFileAsync('wsl.exe', ['-l', '-q'], {
      timeout: WSL_DISCOVERY_TIMEOUT_MS,
      windowsHide: true,
      encoding: 'buffer',
    });
    const distros = raw
      .toString('utf16le')
      .split(/\r?\n/)
      .map((d) => d.trim())
      .filter(Boolean);

    for (const distro of distros) {
      try {
        const { stdout } = await execFileAsync(
          'wsl.exe',
          ['-d', distro, '-e', 'sh', '-c', 'echo $HOME'],
          { timeout: WSL_DISCOVERY_TIMEOUT_MS, windowsHide: true },
        );
        const home = stdout.toString().trim();
        if (!home) continue;
        roots.push(`\\\\wsl.localhost\\${distro}${home.replace(/\//g, '\\')}\\.claude`);
      } catch {
        // distro stopped or unreachable — skip it
      }
    }
  } catch {
    // no WSL installed — the Windows root alone is fine
  }

  return roots;
}

/** Discovery runs once and the resulting promise is shared by every scan. */
function discoverRoots(): Promise<string[]> {
  if (!cachedRoots) cachedRoots = discoverRootsUncached();
  return cachedRoots;
}

async function readSessionsIn(root: string): Promise<ClaudeSession[]> {
  const dir = path.join(root, 'sessions');
  let names: string[];
  try {
    names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }

  const sessions: ClaudeSession[] = [];
  for (const name of names) {
    try {
      const raw = JSON.parse(await fs.promises.readFile(path.join(dir, name), 'utf-8'));
      if (!raw?.sessionId || !raw?.cwd) continue;
      if (!VALID_STATUSES.includes(raw.status)) continue;

      sessions.push({
        sessionId: raw.sessionId,
        pid: Number(raw.pid) || 0,
        cwd: raw.cwd,
        status: raw.status,
        kind: raw.kind ?? '',
        startedAt: Number(raw.startedAt) || 0,
        aiTitle: null,
      });
    } catch {
      // half-written or malformed file — the next poll will pick it up
    }
  }
  return sessions;
}

/** Locates the transcript file for a session, searching all roots. */
async function findTranscript(sessionId: string): Promise<string | null> {
  for (const root of await discoverRoots()) {
    const projectsDir = path.join(root, 'projects');
    let slugs: string[];
    try {
      slugs = await fs.promises.readdir(projectsDir);
    } catch {
      continue;
    }

    for (const slug of slugs) {
      const file = path.join(projectsDir, slug, `${sessionId}.jsonl`);
      try {
        await fs.promises.access(file);
        return file;
      } catch {
        continue;
      }
    }
  }
  return null;
}

/**
 * Last `ai-title` record in the session transcript, searched across all
 * roots. Cached per sessionId and invalidated by the transcript's mtime, so
 * a transcript is only re-read when it has actually changed since the last
 * scan — including when the cached result was `null`.
 */
async function resolveAiTitle(sessionId: string): Promise<string | null> {
  const file = await findTranscript(sessionId);
  if (!file) return null;

  let mtimeMs: number;
  try {
    mtimeMs = (await fs.promises.stat(file)).mtimeMs;
  } catch {
    return null;
  }

  const cached = titleCache.get(sessionId);
  if (cached && cached.transcriptPath === file && cached.mtimeMs === mtimeMs) {
    return cached.title;
  }

  let title: string | null = null;
  try {
    const lines = (await fs.promises.readFile(file, 'utf-8')).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"ai-title"')) continue;
      const record = JSON.parse(lines[i]);
      if (record?.type === 'ai-title' && record.aiTitle) {
        title = record.aiTitle;
        break;
      }
    }
  } catch {
    // unreadable transcript — treated as "no title", never as an error
  }

  titleCache.set(sessionId, { transcriptPath: file, mtimeMs, title });
  return title;
}

export async function scanSessions(): Promise<ClaudeSession[]> {
  const roots = await withTimeout<string[] | null>(discoverRoots(), ROOT_SCAN_TIMEOUT_MS, null);
  // Discovery that never settles must abort the scan rather than report an
  // empty root list, which the renderer would read as "no sessions".
  if (!roots) throw new Error('claude session root discovery timed out');
  // Each root is bounded independently, so an unreachable WSL mount cannot
  // stall the Windows root or wedge the scan loop.
  const sessions = (
    await Promise.all(
      roots.map((root) => withTimeout(readSessionsIn(root), ROOT_SCAN_TIMEOUT_MS, [])),
    )
  ).flat();

  // Resolving the title means reading a transcript, so only do it where a cwd
  // collision makes it necessary to tell two sessions apart.
  const perCwd = new Map<string, number>();
  for (const s of sessions) {
    const key = canonicalPath(s.cwd);
    perCwd.set(key, (perCwd.get(key) ?? 0) + 1);
  }
  const collided = sessions.filter((s) => (perCwd.get(canonicalPath(s.cwd)) ?? 0) > 1);
  const titles = await Promise.all(collided.map((s) => resolveAiTitle(s.sessionId)));
  collided.forEach((s, i) => {
    s.aiTitle = titles[i];
  });

  // Drop cache entries for sessions that no longer appear, so the cache
  // doesn't grow without bound across a long-running app.
  const currentIds = new Set(sessions.map((s) => s.sessionId));
  for (const id of titleCache.keys()) {
    if (!currentIds.has(id)) titleCache.delete(id);
  }

  return sessions;
}

export function startScanning(send: (sessions: ClaudeSession[]) => void) {
  if (timer) return;
  const tick = () => {
    if (scanInFlight) return; // a slow scan (e.g. sleepy 9P mount) must not pile up
    scanInFlight = true;
    const gen = generation;
    scanSessions()
      .then((sessions) => {
        if (gen !== generation) return; // stopScanning ran while this was in flight
        send(sessions);
      })
      .catch(() => {
        // A failed scan must not push anything: the renderer keeps its previous
        // correlation and falls back to the heuristic rather than going idle.
      })
      .finally(() => {
        if (gen === generation) scanInFlight = false;
      });
  };
  tick();
  timer = setInterval(tick, POLL_MS);
}

export function stopScanning() {
  if (timer) clearInterval(timer);
  timer = null;
  generation++;
  scanInFlight = false;
}
