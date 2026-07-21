import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import type { ClaudeSession, ClaudeStatus } from '@shared/types';
import { canonicalPath } from '@shared/path-normalize';

const POLL_MS = 1000;
const WSL_DISCOVERY_TIMEOUT_MS = 3000;
const VALID_STATUSES: ClaudeStatus[] = ['idle', 'busy', 'waiting', 'shell'];

let cachedRoots: string[] | null = null;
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
function discoverRoots(): string[] {
  if (cachedRoots) return cachedRoots;

  const roots = [path.join(os.homedir(), '.claude')];

  try {
    // wsl.exe writes UTF-16LE.
    const raw = execFileSync('wsl.exe', ['-l', '-q'], {
      timeout: WSL_DISCOVERY_TIMEOUT_MS,
      windowsHide: true,
    });
    const distros = raw
      .toString('utf16le')
      .split(/\r?\n/)
      .map((d) => d.trim())
      .filter(Boolean);

    for (const distro of distros) {
      try {
        const home = execFileSync('wsl.exe', ['-d', distro, '-e', 'sh', '-c', 'echo $HOME'], {
          timeout: WSL_DISCOVERY_TIMEOUT_MS,
          windowsHide: true,
        })
          .toString('utf-8')
          .trim();
        if (!home) continue;
        roots.push(`\\\\wsl.localhost\\${distro}${home.replace(/\//g, '\\')}\\.claude`);
      } catch {
        // distro stopped or unreachable — skip it
      }
    }
  } catch {
    // no WSL installed — the Windows root alone is fine
  }

  cachedRoots = roots;
  return roots;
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
  for (const root of discoverRoots()) {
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
  const sessions = (await Promise.all(discoverRoots().map(readSessionsIn))).flat();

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
