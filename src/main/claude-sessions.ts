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

function readSessionsIn(root: string): ClaudeSession[] {
  const dir = path.join(root, 'sessions');
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }

  const sessions: ClaudeSession[] = [];
  for (const name of names) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8'));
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

/** Last `ai-title` record in the session transcript, searched across all roots. */
function resolveAiTitle(sessionId: string): string | null {
  for (const root of discoverRoots()) {
    const projectsDir = path.join(root, 'projects');
    let slugs: string[];
    try {
      slugs = fs.readdirSync(projectsDir);
    } catch {
      continue;
    }

    for (const slug of slugs) {
      const file = path.join(projectsDir, slug, `${sessionId}.jsonl`);
      if (!fs.existsSync(file)) continue;
      try {
        const lines = fs.readFileSync(file, 'utf-8').split('\n');
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('"ai-title"')) continue;
          const record = JSON.parse(lines[i]);
          if (record?.type === 'ai-title' && record.aiTitle) return record.aiTitle;
        }
      } catch {
        // unreadable transcript — treated as "no title", never as an error
      }
      return null;
    }
  }
  return null;
}

export function scanSessions(): ClaudeSession[] {
  const sessions = discoverRoots().flatMap(readSessionsIn);

  // Resolving the title means reading a transcript, so only do it where a cwd
  // collision makes it necessary to tell two sessions apart.
  const perCwd = new Map<string, number>();
  for (const s of sessions) {
    const key = canonicalPath(s.cwd);
    perCwd.set(key, (perCwd.get(key) ?? 0) + 1);
  }
  for (const s of sessions) {
    if ((perCwd.get(canonicalPath(s.cwd)) ?? 0) > 1) {
      s.aiTitle = resolveAiTitle(s.sessionId);
    }
  }

  return sessions;
}

export function startScanning(send: (sessions: ClaudeSession[]) => void) {
  if (timer) return;
  const tick = () => {
    try {
      send(scanSessions());
    } catch {
      // A failed scan must not push anything: the renderer keeps its previous
      // correlation and falls back to the heuristic rather than going idle.
    }
  };
  tick();
  timer = setInterval(tick, POLL_MS);
}

export function stopScanning() {
  if (timer) clearInterval(timer);
  timer = null;
}
