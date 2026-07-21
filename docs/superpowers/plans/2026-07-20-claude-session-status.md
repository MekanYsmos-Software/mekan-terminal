# Claude Session Status and Terminal Titles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the byte-throughput busy/waiting heuristic with the authoritative status Claude Code writes to `~/.claude/sessions/*.json`, and name unrenamed terminal tabs after the model-generated session title Claude emits via OSC 0.

**Architecture:** A main-process scanner polls both session roots (Windows and WSL) every second and pushes a normalized `ClaudeSession[]` to the renderer. The renderer correlates those sessions to terminals by normalized `cwd`, using the transcript ai-title only to break ties. Correlated terminals take their `busy`/`waiting` from the session file; uncorrelated terminals keep today's heuristic as a fallback.

**Tech Stack:** Electron 33, TypeScript, React 19, Zustand, xterm 5.3, Vitest.

## Global Constraints

- **Language: English only.** All UI text, strings, comments, identifiers, and commit messages. No Portuguese. (`CLAUDE.md`)
- IPC channels follow the `domain:action` pattern.
- Tests are Vitest, `environment: 'node'`, matched by `src/**/*.test.ts` (`vitest.config.ts`). Run with `npm test`.
- The `@shared` alias resolves to `src/shared`.
- No new UI components. No writes to `settings.json` or `~/.claude.json`. No hooks.
- Never force a terminal to `idle` on scan failure — fall back to the heuristic.

## Spec

`docs/superpowers/specs/2026-07-20-claude-session-status-design.md`

## Refinement to the spec

The spec has `correlateSessions(sessions, terminals, resolveAiTitle)` with the transcript
read injected. Correlation runs in the renderer (it needs terminal `cwd`/`createdAt`), but
reading transcripts needs `fs`, which is main-only — an injected callback would have to be
async and would make the function impure in practice.

Instead the main process resolves `aiTitle` **only for sessions whose canonical `cwd`
collides with another session's**, and ships it on the `ClaudeSession` object. Both spec
invariants hold: the function stays pure and synchronous, and the transcript read stays off
the common path. Task 4 implements the collision-only rule.

## File Structure

| File | Responsibility |
|---|---|
| `src/shared/path-normalize.ts` (create) | Pure Windows↔WSL path conversion and canonical form |
| `src/shared/path-normalize.test.ts` (create) | Tests for the above |
| `src/shared/claude-title.ts` (create) | Pure OSC 0 title parsing and context-usage parsing |
| `src/shared/claude-title.test.ts` (create) | Tests for the above |
| `src/shared/claude-correlate.ts` (create) | Pure session↔terminal correlation |
| `src/shared/claude-correlate.test.ts` (create) | Tests for the above |
| `src/main/ipc/clipboard-path.ts` (modify) | Consumes `path-normalize`, keeps quoting only |
| `src/main/claude-sessions.ts` (create) | Root discovery, disk scan, ai-title resolution, push loop |
| `src/main/ipc/claude-sessions.ts` (create) | IPC registration and lifecycle |
| `src/main/preload.ts` (modify) | `claudeSessions.onUpdate` subscription |
| `src/main/index.ts` (modify) | Register and start/stop the scanner |
| `src/shared/types.ts` (modify) | `ClaudeSession`, extended `TerminalInstance`/`TerminalConfig` |
| `src/renderer/stores/terminals.ts` (modify) | New fields, migration, `applyClaudeSessions`, `displayName` |
| `src/renderer/stores/terminal-monitor.ts` (modify) | Title capture, context fix, heuristic gated on correlation |
| `src/renderer/components/TerminalPane/TerminalPane.tsx` (modify) | Render the display name |

---

### Task 1: Extract pure path normalization

**Files:**
- Create: `src/shared/path-normalize.ts`
- Create: `src/shared/path-normalize.test.ts`
- Modify: `src/main/ipc/clipboard-path.ts:3-22`

**Interfaces:**
- Consumes: nothing.
- Produces: `winToWslPath(p: string): string`, `wslToWinPath(p: string): string`, `canonicalPath(p: string): string`.

- [ ] **Step 1: Write the failing test**

Create `src/shared/path-normalize.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { winToWslPath, wslToWinPath, canonicalPath } from './path-normalize';

describe('winToWslPath', () => {
  it('converts a drive path and lowercases the letter', () => {
    expect(winToWslPath('C:\\Projetos\\mekan')).toBe('/mnt/c/Projetos/mekan');
  });

  it('preserves spaces', () => {
    expect(winToWslPath('C:\\My Projects\\a')).toBe('/mnt/c/My Projects/a');
  });

  it('leaves a non-Windows path untouched', () => {
    expect(winToWslPath('/home/lucas')).toBe('/home/lucas');
  });
});

describe('wslToWinPath', () => {
  it('converts a /mnt path and uppercases the drive', () => {
    expect(wslToWinPath('/mnt/c/Projetos/mekan')).toBe('C:\\Projetos\\mekan');
  });

  it('leaves a native Linux path untouched', () => {
    expect(wslToWinPath('/home/lucas/code')).toBe('/home/lucas/code');
  });

  it('round trips with winToWslPath', () => {
    expect(wslToWinPath(winToWslPath('D:\\a\\b'))).toBe('D:\\a\\b');
  });
});

describe('canonicalPath', () => {
  it('makes the two roots compare equal', () => {
    expect(canonicalPath('/mnt/c/Projetos/mekan-terminal'))
      .toBe(canonicalPath('C:\\Projetos\\mekan-terminal'));
  });

  it('ignores a trailing separator', () => {
    expect(canonicalPath('C:\\Projetos\\x\\')).toBe(canonicalPath('C:\\Projetos\\x'));
  });

  it('ignores case', () => {
    expect(canonicalPath('C:\\PROJETOS\\X')).toBe(canonicalPath('c:\\projetos\\x'));
  });

  it('keeps distinct paths distinct', () => {
    expect(canonicalPath('C:\\a')).not.toBe(canonicalPath('C:\\b'));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/shared/path-normalize.test.ts`
Expected: FAIL — `Failed to resolve import "./path-normalize"`.

- [ ] **Step 3: Write the implementation**

Create `src/shared/path-normalize.ts`:

```ts
const WIN_DRIVE_RE = /^([A-Za-z]):[\\/](.*)$/;
const WSL_MNT_RE = /^\/mnt\/([a-zA-Z])\/(.*)$/;

/** `C:\Projetos\x` -> `/mnt/c/Projetos/x`. Non-Windows paths pass through. */
export function winToWslPath(p: string): string {
  const match = p.match(WIN_DRIVE_RE);
  if (!match) return p;
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

/** `/mnt/c/Projetos/x` -> `C:\Projetos\x`. Native Linux paths pass through. */
export function wslToWinPath(p: string): string {
  const match = p.match(WSL_MNT_RE);
  if (!match) return p;
  return `${match[1].toUpperCase()}:\\${match[2].replace(/\//g, '\\')}`;
}

/**
 * Comparable form for paths that may arrive in either flavour. Session files
 * written from WSL use `/mnt/c/...` while Windows ones use `C:\...`.
 */
export function canonicalPath(p: string): string {
  return wslToWinPath(p)
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/shared/path-normalize.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 5: Refactor `toShellPath` onto the shared helper**

Replace the whole body of `src/main/ipc/clipboard-path.ts`:

```ts
import type { ShellType } from '@shared/types';
import { winToWslPath } from '@shared/path-normalize';

export function toShellPath(winPath: string, shellType: ShellType): string {
  const result = shellType === 'wsl' ? winToWslPath(winPath) : winPath;

  if (shellType === 'cmd') {
    return `"${result}"`;
  }

  if (shellType === 'wsl') {
    return `'${result.replace(/'/g, "'\\''")}'`;
  }

  // pwsh
  return `'${result.replace(/'/g, "''")}'`;
}
```

- [ ] **Step 6: Run the full suite to verify nothing regressed**

Run: `npm test`
Expected: PASS — `clipboard-path.test.ts` must still pass all 5 of its existing tests unchanged.

- [ ] **Step 7: Commit**

```bash
git add src/shared/path-normalize.ts src/shared/path-normalize.test.ts src/main/ipc/clipboard-path.ts
git commit -m "refactor(paths): extract pure Windows/WSL path normalization"
```

---

### Task 2: Parse the OSC 0 title and the context usage

**Files:**
- Create: `src/shared/claude-title.ts`
- Create: `src/shared/claude-title.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `parseClaudeTitle(title: string): string | null`, `parseContextUsage(text: string): number | null`.

Background the implementer needs: Claude Code writes `ESC ] 0 ; <glyph> <title> BEL`. The glyph is `✳` (U+2733) when idle and alternates `⠂` (U+2802) / `⠐` (U+2810) when busy. Any title without one of those three glyphs came from the user's shell prompt (oh-my-posh writes the cwd there) and must be ignored. `Claude Code` is Claude's own placeholder before a title is generated and carries no information.

- [ ] **Step 1: Write the failing test**

Create `src/shared/claude-title.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parseClaudeTitle, parseContextUsage } from './claude-title';

describe('parseClaudeTitle', () => {
  it('accepts the idle glyph', () => {
    expect(parseClaudeTitle('✳ Fix auth token refresh')).toBe('Fix auth token refresh');
  });

  it('accepts both busy glyphs', () => {
    expect(parseClaudeTitle('⠂ Fix auth token refresh')).toBe('Fix auth token refresh');
    expect(parseClaudeTitle('⠐ Fix auth token refresh')).toBe('Fix auth token refresh');
  });

  it('rejects a shell-set title', () => {
    expect(parseClaudeTitle('~/projetos/foo')).toBeNull();
    expect(parseClaudeTitle('C:\\Projetos\\mekan-terminal')).toBeNull();
  });

  it('rejects the generic placeholders', () => {
    expect(parseClaudeTitle('✳ Claude Code')).toBeNull();
    expect(parseClaudeTitle('claude · resume')).toBeNull();
    expect(parseClaudeTitle('2 awaiting input · claude agents')).toBeNull();
  });

  it('rejects an empty or glyph-only title', () => {
    expect(parseClaudeTitle('')).toBeNull();
    expect(parseClaudeTitle('✳')).toBeNull();
    expect(parseClaudeTitle('✳ ')).toBeNull();
  });
});

describe('parseContextUsage', () => {
  it('reads the statusline k/k format', () => {
    expect(parseContextUsage('Opus | mekan-terminal@main | 18k/200k | 5h 12%')).toBe(9);
  });

  it('reads the m/k format', () => {
    expect(parseContextUsage('Opus | 1.2m/2m | 5h 12%')).toBe(60);
  });

  it('returns null on unrelated text', () => {
    expect(parseContextUsage('npm run build finished in 4s')).toBeNull();
  });

  it('returns null when used exceeds total', () => {
    expect(parseContextUsage('900k/200k')).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/shared/claude-title.test.ts`
Expected: FAIL — `Failed to resolve import "./claude-title"`.

- [ ] **Step 3: Write the implementation**

Create `src/shared/claude-title.ts`:

```ts
/** Idle marker, then the two alternating busy markers. */
const TITLE_GLYPHS = ['✳', '⠂', '⠐'];

/** Claude's own placeholders — present, but they identify nothing. */
const GENERIC_TITLES = new Set(['claude code', 'claude · resume']);

/**
 * Extracts the model-generated session title from an OSC 0 title.
 * Returns null when the title did not come from Claude Code, which is how a
 * shell prompt writing to the title is filtered out.
 */
export function parseClaudeTitle(title: string): string | null {
  if (!title || !TITLE_GLYPHS.includes(title[0])) return null;

  const rest = title.slice(1).trim();
  if (!rest) return null;

  const lower = rest.toLowerCase();
  if (GENERIC_TITLES.has(lower)) return null;
  if (lower.endsWith('claude agents')) return null;

  return rest;
}

const USAGE_RE = /(\d+(?:\.\d+)?)([km])\/(\d+(?:\.\d+)?)([km])/i;

function toTokens(value: string, unit: string): number {
  const n = parseFloat(value);
  return unit.toLowerCase() === 'm' ? n * 1_000_000 : n * 1_000;
}

/**
 * Reads the `<used>/<total>` pair the user's statusline emits (`18k/200k`) and
 * returns it as a whole percentage. Returns null when the text has no such pair.
 */
export function parseContextUsage(text: string): number | null {
  const match = text.match(USAGE_RE);
  if (!match) return null;

  const used = toTokens(match[1], match[2]);
  const total = toTokens(match[3], match[4]);
  if (!total || used > total) return null;

  return Math.round((used / total) * 100);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/shared/claude-title.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add src/shared/claude-title.ts src/shared/claude-title.test.ts
git commit -m "feat(claude): parse OSC 0 session titles and statusline context usage"
```

---

### Task 3: Correlate sessions to terminals

**Files:**
- Create: `src/shared/claude-correlate.ts`
- Create: `src/shared/claude-correlate.test.ts`
- Modify: `src/shared/types.ts` (append the `ClaudeSession` interface)

**Interfaces:**
- Consumes: `canonicalPath` from Task 1.
- Produces: `ClaudeSession`, `ClaudeStatus`, `CorrelationTarget`, `correlateSessions(sessions: ClaudeSession[], terminals: CorrelationTarget[]): Record<string, ClaudeSession>` keyed by terminal id.

Rules, in order: keep sessions with `kind === 'interactive'` whose `startedAt >= terminal.createdAt` and whose canonical `cwd` matches; exactly one candidate wins; more than one is broken by comparing `aiTitle` to the terminal's `claudeTitle`; anything still ambiguous correlates nothing. A session already taken by another terminal is not reused.

- [ ] **Step 1: Add the shared types**

Append to `src/shared/types.ts`:

```ts
export type ClaudeStatus = 'idle' | 'busy' | 'waiting' | 'shell';

export interface ClaudeSession {
  sessionId: string;
  pid: number;
  cwd: string;
  status: ClaudeStatus;
  kind: string;
  startedAt: number;
  /** Resolved from the transcript only when several sessions share a cwd. */
  aiTitle: string | null;
}
```

- [ ] **Step 2: Write the failing test**

Create `src/shared/claude-correlate.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { correlateSessions } from './claude-correlate';
import type { ClaudeSession } from './types';

function session(over: Partial<ClaudeSession> = {}): ClaudeSession {
  return {
    sessionId: 's1',
    pid: 1,
    cwd: 'C:\\Projetos\\mekan-terminal',
    status: 'busy',
    kind: 'interactive',
    startedAt: 2000,
    aiTitle: null,
    ...over,
  };
}

const terminal = { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 };

describe('correlateSessions', () => {
  it('matches a single session in the same cwd', () => {
    const result = correlateSessions([session()], [terminal]);
    expect(result.t1.sessionId).toBe('s1');
  });

  it('matches across the WSL and Windows path flavours', () => {
    const result = correlateSessions(
      [session({ cwd: '/mnt/c/Projetos/mekan-terminal' })],
      [terminal],
    );
    expect(result.t1.sessionId).toBe('s1');
  });

  it('ignores non-interactive sessions', () => {
    const result = correlateSessions([session({ kind: 'sdk' })], [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('rejects an orphan that started before the terminal existed', () => {
    const result = correlateSessions([session({ startedAt: 500 })], [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('ignores a session in a different cwd', () => {
    const result = correlateSessions([session({ cwd: 'C:\\Projetos\\other' })], [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('breaks a tie using the ai title', () => {
    const sessions = [
      session({ sessionId: 's1', aiTitle: 'Fix auth bug' }),
      session({ sessionId: 's2', aiTitle: 'Add dark mode' }),
    ];
    const terminals = [{ ...terminal, claudeTitle: 'Add dark mode' }];
    const result = correlateSessions(sessions, terminals);
    expect(result.t1.sessionId).toBe('s2');
  });

  it('correlates nothing when a tie cannot be broken', () => {
    const sessions = [session({ sessionId: 's1' }), session({ sessionId: 's2' })];
    const result = correlateSessions(sessions, [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('correlates nothing when the transcript title is unavailable', () => {
    const sessions = [
      session({ sessionId: 's1', aiTitle: null }),
      session({ sessionId: 's2', aiTitle: null }),
    ];
    const terminals = [{ ...terminal, claudeTitle: 'Add dark mode' }];
    const result = correlateSessions(sessions, terminals);
    expect(result.t1).toBeUndefined();
  });

  it('does not give the same session to two terminals', () => {
    const terminals = [
      { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
      { id: 't2', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
    ];
    const result = correlateSessions([session()], terminals);
    const matched = [result.t1, result.t2].filter(Boolean);
    expect(matched).toHaveLength(1);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run src/shared/claude-correlate.test.ts`
Expected: FAIL — `Failed to resolve import "./claude-correlate"`.

- [ ] **Step 4: Write the implementation**

Create `src/shared/claude-correlate.ts`:

```ts
import type { ClaudeSession } from './types';
import { canonicalPath } from './path-normalize';

export interface CorrelationTarget {
  id: string;
  cwd: string;
  createdAt: number;
  /** Last title parsed from the terminal's OSC 0 stream, if any. */
  claudeTitle?: string;
}

/**
 * Maps terminal id -> session. Deliberately conservative: an ambiguous terminal
 * gets no session at all rather than a guess, because a wrong correlation would
 * show another conversation's status on the tab.
 */
export function correlateSessions(
  sessions: ClaudeSession[],
  terminals: CorrelationTarget[],
): Record<string, ClaudeSession> {
  const live = sessions.filter((s) => s.kind === 'interactive');
  const result: Record<string, ClaudeSession> = {};
  const taken = new Set<string>();

  const candidatesFor = (terminal: CorrelationTarget) =>
    live.filter(
      (s) =>
        !taken.has(s.sessionId) &&
        s.startedAt >= terminal.createdAt &&
        canonicalPath(s.cwd) === canonicalPath(terminal.cwd),
    );

  // Unambiguous terminals first, so they never lose their session to a
  // tie-break decision made for a neighbour.
  const deferred: CorrelationTarget[] = [];
  for (const terminal of terminals) {
    const candidates = candidatesFor(terminal);
    if (candidates.length === 1) {
      result[terminal.id] = candidates[0];
      taken.add(candidates[0].sessionId);
    } else if (candidates.length > 1) {
      deferred.push(terminal);
    }
  }

  for (const terminal of deferred) {
    const candidates = candidatesFor(terminal);
    if (candidates.length === 1) {
      result[terminal.id] = candidates[0];
      taken.add(candidates[0].sessionId);
      continue;
    }
    if (!terminal.claudeTitle) continue;

    const byTitle = candidates.filter((s) => s.aiTitle === terminal.claudeTitle);
    if (byTitle.length === 1) {
      result[terminal.id] = byTitle[0];
      taken.add(byTitle[0].sessionId);
    }
  }

  return result;
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/shared/claude-correlate.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 6: Commit**

```bash
git add src/shared/claude-correlate.ts src/shared/claude-correlate.test.ts src/shared/types.ts
git commit -m "feat(claude): correlate session files to terminals by cwd"
```

---

### Task 4: Scan the session roots on disk

**Files:**
- Create: `src/main/claude-sessions.ts`

**Interfaces:**
- Consumes: `ClaudeSession`, `ClaudeStatus` from Task 3; `canonicalPath` from Task 1.
- Produces: `scanSessions(): ClaudeSession[]`, `startScanning(send: (sessions: ClaudeSession[]) => void): void`, `stopScanning(): void`.

Reference for the file shape being parsed:

```json
{"pid":34295,"sessionId":"25771aeb-…","cwd":"/mnt/c/Projetos/mekan-terminal",
 "startedAt":1784595555614,"kind":"interactive","status":"idle","updatedAt":…}
```

and the transcript record the tie-break reads, whose last occurrence wins:

```json
{"type":"ai-title","aiTitle":"Fix Supabase relationship error","sessionId":"0051a191-…"}
```

- [ ] **Step 1: Write the implementation**

Create `src/main/claude-sessions.ts`:

```ts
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
```

- [ ] **Step 2: Verify it compiles**

Run: `npm run build:main`
Expected: build succeeds with no TypeScript errors.

- [ ] **Step 3: Verify it reads real files**

Run:

```bash
node -e "const s=require('./dist/main/index.js')" 2>/dev/null; \
npx tsx -e "import {scanSessions} from './src/main/claude-sessions'; console.log(JSON.stringify(scanSessions(),null,2))" \
  || echo "tsx unavailable — verify from the running app instead"
```

Expected: an array of sessions with `status` among `idle`/`busy`/`waiting`/`shell`. If `tsx` is not installed, skip this step and rely on Task 5's manual check.

- [ ] **Step 4: Commit**

```bash
git add src/main/claude-sessions.ts
git commit -m "feat(claude): scan Windows and WSL session roots"
```

---

### Task 5: Wire the scanner through IPC

**Files:**
- Create: `src/main/ipc/claude-sessions.ts`
- Modify: `src/main/preload.ts:47` (after the `terminal` block)
- Modify: `src/main/index.ts:11` and `:105`
- Modify: `src/shared/types.ts` (the `window.mekan` API interface)

**Interfaces:**
- Consumes: `startScanning`/`stopScanning` from Task 4.
- Produces: channel `claude-sessions:update`; renderer API `window.mekan.claudeSessions.onUpdate(cb: (sessions: ClaudeSession[]) => void): () => void`.

- [ ] **Step 1: Create the IPC module**

Create `src/main/ipc/claude-sessions.ts`:

```ts
import { BrowserWindow } from 'electron';
import { startScanning, stopScanning } from '../claude-sessions';
import type { ClaudeSession } from '@shared/types';

export function register(win: BrowserWindow) {
  startScanning((sessions: ClaudeSession[]) => {
    if (win.isDestroyed()) return;
    win.webContents.send('claude-sessions:update', sessions);
  });
}

export function dispose() {
  stopScanning();
}
```

- [ ] **Step 2: Register it in the main process**

In `src/main/index.ts`, add the import next to the other ipc imports (after line 11):

```ts
import * as claudeSessionsIpc from './ipc/claude-sessions';
```

and after `clipboardIpc.register();` (line 106) add:

```ts
  claudeSessionsIpc.register(mainWindow);
```

Then stop the timer on shutdown — add to the existing `app.on('will-quit', …)` handler, or create it if absent:

```ts
app.on('will-quit', () => {
  claudeSessionsIpc.dispose();
});
```

- [ ] **Step 3: Expose it in preload**

In `src/main/preload.ts`, after the `terminal` block closes (line 47), add a sibling key:

```ts
  claudeSessions: {
    onUpdate: (callback: (sessions: ClaudeSession[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, sessions: ClaudeSession[]) =>
        callback(sessions);
      ipcRenderer.on('claude-sessions:update', listener);
      return () => ipcRenderer.removeListener('claude-sessions:update', listener);
    },
  },
```

Add `ClaudeSession` to the existing `@shared/types` import at the top of the file.

- [ ] **Step 4: Declare it on the window API type**

In `src/shared/types.ts`, inside the interface describing `window.mekan` (the one containing `terminal`, `git`, `layout`), add:

```ts
  claudeSessions: {
    onUpdate(callback: (sessions: ClaudeSession[]) => void): () => void;
  };
```

- [ ] **Step 5: Verify the build**

Run: `npm run build`
Expected: both main and renderer build with no TypeScript errors.

- [ ] **Step 6: Verify the push works end to end**

Run `npm run dev`, open the app with a terminal running `claude`, and in DevTools console:

```js
window.mekan.claudeSessions.onUpdate((s) => console.log(s))
```

Expected: an array logged roughly once per second, containing your live session with a `status` field that changes to `busy` when you send Claude a prompt.

- [ ] **Step 7: Commit**

```bash
git add src/main/ipc/claude-sessions.ts src/main/index.ts src/main/preload.ts src/shared/types.ts
git commit -m "feat(claude): push session status to the renderer"
```

---

### Task 6: Extend the terminal store

**Files:**
- Modify: `src/shared/types.ts:25-43` (`TerminalInstance`, `TerminalConfig`)
- Modify: `src/renderer/stores/terminals.ts:8-16` (`saveLayout`), `:90-101` (spawn), `:110-124` (restore), `:157-166` (rename)

**Interfaces:**
- Consumes: `correlateSessions`, `CorrelationTarget` from Task 3; `ClaudeSession` from Task 3.
- Produces: `terminalDisplayName(t: TerminalInstance): string`; store actions `applyClaudeSessions(sessions: ClaudeSession[]): void` and `setClaudeTitle(projectId: string, terminalId: string, title: string): void`.

- [ ] **Step 1: Extend the shared types**

In `src/shared/types.ts`, replace the `TerminalInstance` and `TerminalConfig` interfaces (lines 24-43) with:

```ts
export interface TerminalInstance {
  id: string;
  projectId: string;
  status: TerminalStatus;
  exitCode: number | null;
  cwd: string;
  shell: ShellType;
  isServer: boolean;
  name: string;
  /** 'user' means the name was typed by the user and is never overridden. */
  nameSource: 'auto' | 'user';
  createdAt: number;
  busy: boolean;
  waiting: boolean;
  claudeContext?: number;
  claudeTitle?: string;
  claudeStatus?: ClaudeStatus;
  claudeSessionId?: string;
}

export interface TerminalConfig {
  shell: ShellType;
  cwd: string;
  name: string;
  isServer: boolean;
  nameSource?: 'auto' | 'user';
  createdAt?: number;
}

/** Tab label: a user-typed name always wins over Claude's session title. */
export function terminalDisplayName(t: TerminalInstance): string {
  if (t.nameSource === 'user') return t.name;
  return t.claudeTitle ?? t.name;
}
```

- [ ] **Step 2: Persist the two new durable fields**

In `src/renderer/stores/terminals.ts`, replace `saveLayout` (lines 8-16):

```ts
function saveLayout(projectId: string, terminals: TerminalInstance[]) {
  const configs: TerminalConfig[] = terminals.map((t) => ({
    shell: t.shell,
    cwd: t.cwd,
    name: t.name,
    isServer: t.isServer,
    nameSource: t.nameSource,
    createdAt: t.createdAt,
  }));
  window.mekan.layout.save({ projectId, terminals: configs });
}

const AUTO_NAME_RE = /^(PS|WSL|CMD|Claude|Server) \d+$/;

/**
 * Layouts saved before this feature have no nameSource. A name matching the
 * generated pattern is treated as auto; anything else is assumed to be the
 * user's, so a real custom name is never overwritten by a session title.
 */
function inferNameSource(cfg: TerminalConfig): 'auto' | 'user' {
  if (cfg.nameSource) return cfg.nameSource;
  return AUTO_NAME_RE.test(cfg.name) ? 'auto' : 'user';
}
```

- [ ] **Step 3: Set the fields on spawn**

In the same file, in `spawnTerminal`, replace the `instance` literal (lines 90-101):

```ts
    const instance: TerminalInstance = {
      id,
      projectId,
      status: 'running',
      exitCode: null,
      cwd,
      shell,
      isServer,
      name,
      nameSource: 'auto',
      createdAt: Date.now(),
      busy: false,
      waiting: false,
    };
```

- [ ] **Step 4: Preserve nameSource on restore**

Restoring currently calls `renameTerminal`, which would mark every restored tab as
user-named. Replace the body of `restoreTerminals` (lines 110-124):

```ts
  async restoreTerminals(projectId) {
    const existing = get().terminals[projectId];
    if (existing && existing.length > 0) return;
    const layout = await window.mekan.layout.load(projectId);
    if (!layout || !layout.terminals || layout.terminals.length === 0) return;
    for (const cfg of layout.terminals) {
      if (cfg.isServer) continue;
      await get().spawnTerminal(projectId, cfg.cwd, cfg.shell);
      const terms = get().terminals[projectId] || [];
      const last = terms[terms.length - 1];
      if (!last) continue;
      const restored = (get().terminals[projectId] || []).map((t) =>
        t.id === last.id
          ? {
              ...t,
              name: cfg.name || t.name,
              nameSource: inferNameSource(cfg),
              createdAt: cfg.createdAt ?? 0,
            }
          : t,
      );
      set((s) => ({ terminals: { ...s.terminals, [projectId]: restored } }));
    }
  },
```

`createdAt: cfg.createdAt ?? 0` is deliberate: a terminal restored from an old layout accepts any live session rather than none.

- [ ] **Step 5: Mark explicit renames as user-owned**

Replace `renameTerminal` (lines 157-166):

```ts
  renameTerminal(projectId, terminalId, name) {
    const updated = (get().terminals[projectId] || []).map((t) =>
      t.id === terminalId ? { ...t, name, nameSource: 'user' as const } : t
    );
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    saveLayout(projectId, updated);
  },
```

- [ ] **Step 6: Add the two new actions**

Add to the `TerminalsState` interface (after `setClaudeContext`, line 35):

```ts
  setClaudeTitle(projectId: string, terminalId: string, title: string): void;
  applyClaudeSessions(sessions: ClaudeSession[]): void;
```

and implement them in the store body:

```ts
  setClaudeTitle(projectId, terminalId, title) {
    const current = get().terminals[projectId] || [];
    if (!current.some((t) => t.id === terminalId && t.claudeTitle !== title)) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: current.map((t) =>
          t.id === terminalId ? { ...t, claudeTitle: title } : t
        ),
      },
    }));
  },

  applyClaudeSessions(sessions) {
    const all = get().terminals;
    const next: Record<string, TerminalInstance[]> = {};
    let changed = false;

    for (const [projectId, terminals] of Object.entries(all)) {
      const matches = correlateSessions(sessions, terminals as CorrelationTarget[]);
      const updated = terminals.map((t) => {
        const session = matches[t.id];
        const claudeStatus = session?.status;
        const busy = claudeStatus === 'busy' || claudeStatus === 'shell';
        const waiting = claudeStatus === 'waiting';
        if (
          t.claudeStatus === claudeStatus &&
          t.claudeSessionId === session?.sessionId &&
          (!claudeStatus || (t.busy === busy && t.waiting === waiting))
        ) {
          return t;
        }
        changed = true;
        if (!claudeStatus) {
          // No session: leave busy/waiting to the byte heuristic.
          return { ...t, claudeStatus: undefined, claudeSessionId: undefined };
        }
        return { ...t, claudeStatus, claudeSessionId: session.sessionId, busy, waiting };
      });
      next[projectId] = updated;
    }

    if (changed) set({ terminals: next });
  },
```

Add the imports at the top of the file:

```ts
import type { ClaudeSession } from '@shared/types';
import { correlateSessions, type CorrelationTarget } from '@shared/claude-correlate';
```

- [ ] **Step 7: Subscribe to the IPC push**

In `src/renderer/App.tsx`, inside the existing top-level `useEffect` that runs once on mount, add:

```ts
    const unsubscribeSessions = window.mekan.claudeSessions.onUpdate((sessions) => {
      useTerminalsStore.getState().applyClaudeSessions(sessions);
    });
    return () => { unsubscribeSessions(); };
```

If that effect already returns a cleanup, add `unsubscribeSessions()` to the existing cleanup instead of adding a second `return`.

- [ ] **Step 8: Render the display name**

In `src/renderer/components/TerminalPane/TerminalPane.tsx:204`, replace:

```tsx
            {terminal?.name ?? 'Terminal'}
```

with:

```tsx
            {terminal ? terminalDisplayName(terminal) : 'Terminal'}
```

and import it: `import { terminalDisplayName } from '@shared/types';`

Leave line 30 and line 158 (`setEditName(terminal?.name ?? '')`) alone — the rename box must edit the underlying `name`, not the session title.

- [ ] **Step 9: Verify the build and suite**

Run: `npm run build && npm test`
Expected: build clean, all tests pass.

- [ ] **Step 10: Commit**

```bash
git add src/shared/types.ts src/renderer/stores/terminals.ts src/renderer/App.tsx src/renderer/components/TerminalPane/TerminalPane.tsx
git commit -m "feat(terminal): name tabs from Claude session titles and status"
```

---

### Task 7: Gate the heuristic and fix the context regex

**Files:**
- Modify: `src/renderer/stores/terminal-monitor.ts:12-13` (regexes), `:130-133` (title), `:145-151` (context), `:153-179` (heuristic)

**Interfaces:**
- Consumes: `parseClaudeTitle`, `parseContextUsage` from Task 2; `setClaudeTitle` from Task 6.
- Produces: nothing.

- [ ] **Step 1: Replace the dead context regex with the shared parsers**

In `src/renderer/stores/terminal-monitor.ts`, delete line 13:

```ts
const CTX_RE = /(\d+(?:\.\d+)?)\s*%\s*ctx/;
```

and add to the imports:

```ts
import { parseClaudeTitle, parseContextUsage } from '@shared/claude-title';
```

`ANSI_RE` on line 12 stays — it is still needed to strip escapes before matching.

- [ ] **Step 2: Capture the session title from OSC 0**

Replace the `onTitleChange` handler (lines 130-133):

```ts
  term.onTitleChange((title) => {
    const claudeTitle = parseClaudeTitle(title);
    if (claudeTitle) store().setClaudeTitle(projectId, terminalId, claudeTitle);
  });
```

The context percentage no longer comes from the title — it is only in the data stream.

- [ ] **Step 3: Fix the context reading in the data stream**

Replace the context block (lines 145-151):

```ts
    if (data.length < 10000 && data.includes('/')) {
      const stripped = data.replace(ANSI_RE, '');
      const percent = parseContextUsage(stripped);
      if (percent !== null) {
        store().setClaudeContext(projectId, terminalId, percent);
      }
    }
```

- [ ] **Step 4: Skip the heuristic for terminals with an authoritative status**

Immediately after the `isUserTyping` early return (line 154), insert:

```ts
    // A correlated Claude session reports its own state; the throughput
    // heuristic would only fight it.
    const terminal = store().getTerminals(projectId).find((t) => t.id === terminalId);
    if (terminal?.claudeStatus) return;
```

- [ ] **Step 5: Verify**

Run: `npm run build && npm test`
Expected: build clean, all tests pass.

- [ ] **Step 6: Verify the behavior manually**

Run `npm run dev`. In a terminal pane, run `claude` and send it a prompt.

Expected:
1. The tab, if never renamed, changes from `WSL 1` to the generated session title once Claude produces one.
2. The busy indicator turns on while Claude works and off when it finishes — including while the pane is **not** focused, which the old heuristic could not do reliably.
3. Renaming the tab pins the name; the session title no longer overrides it.
4. Exiting Claude reverts an auto-named tab to `WSL 1`.
5. A pane running `npm run dev` still shows busy from the heuristic.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/stores/terminal-monitor.ts
git commit -m "fix(terminal): use Claude session status and repair context parsing"
```

---

## Self-Review Notes

Spec coverage verified section by section: title parsing (Task 2), the four-state status
(Tasks 4/6), correlation with its `kind` filter and `startedAt` orphan rule (Task 3), dual
roots with discovery (Task 4), store fields and migration (Task 6), status derivation table
(Task 6 Step 6), context fix (Task 7), and the failure behaviour of never forcing idle
(Task 4 Step 1 and Task 6 Step 6).

Deliberate deviation from the spec — `resolveAiTitle` is resolved in main and shipped on
the session rather than injected into the correlator — is documented under "Refinement to
the spec" above, with both original invariants preserved.
