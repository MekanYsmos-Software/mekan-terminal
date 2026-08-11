# Open Project in a New Window — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a project be moved into its own dedicated window and back again, keeping its terminal processes alive and their scrollback intact.

**Architecture:** The Electron main process becomes the authority on which window owns which project, holding a window registry and a `projectId → windowId` map that it broadcasts to every renderer. Each PTY gains a bounded scrollback ring buffer in main and resolves its target window at send time, so a terminal can be re-pointed at a different window and replayed into it without restarting the process. A dedicated window is the same `index.html` loaded with `?window=project&projectId=…`, rendering a stripped-down shell around the existing `TerminalGrid`.

**Tech Stack:** Electron 33, TypeScript, node-pty, React 19, Zustand, xterm.js, Vitest (node environment).

## Global Constraints

- **Language: English only.** All UI text, user-facing strings, code comments, commit messages, and identifiers must be in English. No Portuguese anywhere.
- IPC channels follow the `domain:action` pattern (e.g. `window:open-project`).
- Tests run under Vitest with `environment: 'node'` and `include: ['src/**/*.test.ts']` — **only `.ts` test files are collected, not `.tsx`.** Renderer React components have no test harness; verify those with `npx tsc --noEmit` and manual checks.
- Baseline before starting: `npm test` → 49 tests passing in 4 files; `npx tsc --noEmit` → clean. Every task must leave both green.
- Modules under test must not import `electron` or `node-pty` — keep testable logic in dependency-free modules.
- A project absent from the ownership map is owned by the main window. Only explicit non-main ownership is stored.

## Terminology

- **Main window** — the app's primary window (`kind: 'main'`). Exactly one exists; closing it quits the app.
- **Project window** — a dedicated window (`kind: 'project'`) bound to a single `projectId`.
- **Owner** — the window a project currently belongs to.
- **Attach** — a renderer telling main "this window is now displaying terminal X"; main re-points the PTY and replays its buffer.

## Design refinement over the spec

The spec left the replay ordering as "main replays after `window:request-adopt`". This plan refines it to a **per-terminal attach**: each terminal pane subscribes to `pty:data:<id>` first, then calls `terminal.attach(id)`. Main re-points the PTY and pushes the buffered history over that same channel, so history and subsequent live output are ordered by the channel itself and no data can slip through the gap. Attaching a terminal that already targets the calling window is a no-op, so freshly spawned terminals are unaffected.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/main/scrollback-buffer.ts` | *new* — byte-bounded output ring buffer. Pure, no Electron. |
| `src/main/window-registry.ts` | *new* — window records + ownership map, ids only. Pure, no Electron. |
| `src/main/window-manager.ts` | *new* — binds the registry to real `BrowserWindow`s; creation, broadcasts, close handling. |
| `src/main/ipc/window.ts` | *new* — `window:*` IPC handlers. |
| `src/main/pty-manager.ts` | store `win` + history per entry, `attachWindow`, `listByProject`. |
| `src/main/claude-manager.ts` | resolve `entry.win` at send time, `attachWindow`. |
| `src/main/ipc/terminal.ts` | `pty:attach` handler. |
| `src/main/ipc/claude.ts` | `claude:attach` handler. |
| `src/main/ipc/claude-sessions.ts` | broadcast to all windows. |
| `src/main/index.ts` | delegate window creation to `window-manager`; window-aware controls and quit. |
| `src/main/preload.ts` | expose `window.*` additions and `terminal.attach` / `claude.attach`. |
| `src/shared/types.ts` | `TerminalSnapshot`, `WindowOwnership`, `AdoptPayload`, `IpcApi` additions. |
| `src/shared/terminal-snapshot.ts` | *new* — `TerminalInstance` ↔ `TerminalSnapshot`. Pure. |
| `src/renderer/stores/windows.ts` | *new* — ownership state in the renderer. |
| `src/renderer/stores/terminals.ts` | `adoptTerminals`, `releaseProject`. |
| `src/renderer/components/Sidebar/ProjectItem.tsx` | context-menu entry + "other window" badge. |
| `src/renderer/components/TerminalGrid/ProjectInOtherWindow.tsx` | *new* — empty state. |
| `src/renderer/components/TerminalGrid/TerminalGrid.tsx` | render the empty state when the project is owned elsewhere. |
| `src/renderer/stores/terminal-monitor.ts` | call `terminal.attach` after subscribing. |
| `src/renderer/ProjectWindowApp.tsx` | *new* — dedicated window shell. |
| `src/renderer/main.tsx` | pick the shell from `location.search`. |

---

## Task 1: Scrollback ring buffer

A pure, byte-bounded buffer of terminal output. Extracted from `pty-manager` so it can be tested without `node-pty`.

**Files:**
- Create: `src/main/scrollback-buffer.ts`
- Test: `src/main/scrollback-buffer.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `createScrollbackBuffer(limitBytes: number): ScrollbackBuffer` where
  `ScrollbackBuffer = { append(data: string): void; read(): string; size(): number; clear(): void }`.
  `SCROLLBACK_LIMIT_BYTES: number` (262144).

- [ ] **Step 1: Write the failing test**

Create `src/main/scrollback-buffer.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { createScrollbackBuffer } from './scrollback-buffer';

describe('createScrollbackBuffer', () => {
  it('starts empty', () => {
    const buf = createScrollbackBuffer(100);
    expect(buf.read()).toBe('');
    expect(buf.size()).toBe(0);
  });

  it('returns appended chunks in order', () => {
    const buf = createScrollbackBuffer(100);
    buf.append('a');
    buf.append('b');
    buf.append('c');
    expect(buf.read()).toBe('abc');
  });

  it('drops the oldest chunks once the limit is exceeded', () => {
    const buf = createScrollbackBuffer(5);
    buf.append('111');
    buf.append('222');
    buf.append('333');
    // '111' is dropped whole; '222333' is 6 bytes which still exceeds 5, so
    // '222' goes too.
    expect(buf.read()).toBe('333');
    expect(buf.size()).toBe(3);
  });

  it('keeps the tail of a single chunk larger than the limit', () => {
    const buf = createScrollbackBuffer(4);
    buf.append('abcdefgh');
    expect(buf.read()).toBe('efgh');
    expect(buf.size()).toBe(4);
  });

  it('measures size in bytes, not code units', () => {
    const buf = createScrollbackBuffer(100);
    buf.append('é');
    expect(buf.size()).toBe(2);
  });

  it('clears back to empty', () => {
    const buf = createScrollbackBuffer(100);
    buf.append('data');
    buf.clear();
    expect(buf.read()).toBe('');
    expect(buf.size()).toBe(0);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/main/scrollback-buffer.test.ts`
Expected: FAIL — `Failed to resolve import "./scrollback-buffer"`.

- [ ] **Step 3: Write the implementation**

Create `src/main/scrollback-buffer.ts`:

```ts
/**
 * Default cap on retained terminal output per PTY. Enough to refill a screen
 * plus a useful amount of history when a terminal is adopted by another
 * window, without letting a chatty process grow main-process memory forever.
 */
export const SCROLLBACK_LIMIT_BYTES = 256 * 1024;

export interface ScrollbackBuffer {
  append(data: string): void;
  read(): string;
  size(): number;
  clear(): void;
}

/**
 * Retains the tail of a terminal's output so a window that adopts the terminal
 * later can be replayed into. Chunks are dropped whole from the front; a single
 * chunk bigger than the limit is truncated to its tail, because the end of the
 * output is what matters on screen.
 */
export function createScrollbackBuffer(limitBytes: number): ScrollbackBuffer {
  let chunks: string[] = [];
  let bytes = 0;

  function trim() {
    while (bytes > limitBytes && chunks.length > 1) {
      bytes -= Buffer.byteLength(chunks[0], 'utf8');
      chunks.shift();
    }
    if (bytes > limitBytes && chunks.length === 1) {
      const only = Buffer.from(chunks[0], 'utf8');
      const tail = only.subarray(only.length - limitBytes).toString('utf8');
      chunks = [tail];
      bytes = Buffer.byteLength(tail, 'utf8');
    }
  }

  return {
    append(data) {
      if (!data) return;
      chunks.push(data);
      bytes += Buffer.byteLength(data, 'utf8');
      trim();
    },
    read() {
      return chunks.join('');
    },
    size() {
      return bytes;
    },
    clear() {
      chunks = [];
      bytes = 0;
    },
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/main/scrollback-buffer.test.ts`
Expected: PASS — 6 tests.

- [ ] **Step 5: Commit**

```bash
git add src/main/scrollback-buffer.ts src/main/scrollback-buffer.test.ts
git commit -m "feat(main): add bounded scrollback buffer for terminal output"
```

---

## Task 2: Window registry (ownership logic)

Pure bookkeeping of which windows exist and who owns what. No `BrowserWindow` — ids only — so it is testable under the node environment.

**Files:**
- Create: `src/main/window-registry.ts`
- Test: `src/main/window-registry.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  type WindowKind = 'main' | 'project';
  interface WindowRecord { id: number; kind: WindowKind; projectId?: string; originWindowId?: number }
  interface WindowRegistry {
    add(record: WindowRecord): void;
    remove(id: number): void;
    get(id: number): WindowRecord | undefined;
    list(): WindowRecord[];
    mainWindowId(): number | null;
    setOwner(projectId: string, windowId: number): void;
    clearOwner(projectId: string): void;
    ownerOf(projectId: string): number | null;
    owners(): Record<string, number>;
    returnTargetFor(windowId: number): number | null;
  }
  createWindowRegistry(): WindowRegistry
  ```

- [ ] **Step 1: Write the failing test**

Create `src/main/window-registry.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { createWindowRegistry, type WindowRegistry } from './window-registry';

describe('createWindowRegistry', () => {
  let reg: WindowRegistry;

  beforeEach(() => {
    reg = createWindowRegistry();
    reg.add({ id: 1, kind: 'main' });
  });

  it('reports the main window id', () => {
    expect(reg.mainWindowId()).toBe(1);
  });

  it('returns null for the main window id when there is none', () => {
    const empty = createWindowRegistry();
    expect(empty.mainWindowId()).toBeNull();
  });

  it('defaults ownership of an unassigned project to the main window', () => {
    expect(reg.ownerOf('proj-a')).toBe(1);
    expect(reg.owners()).toEqual({});
  });

  it('records explicit ownership', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    expect(reg.ownerOf('proj-a')).toBe(2);
    expect(reg.owners()).toEqual({ 'proj-a': 2 });
  });

  it('drops explicit ownership when set back to the main window', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    reg.setOwner('proj-a', 1);
    expect(reg.owners()).toEqual({});
    expect(reg.ownerOf('proj-a')).toBe(1);
  });

  it('clears ownership explicitly', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    reg.clearOwner('proj-a');
    expect(reg.ownerOf('proj-a')).toBe(1);
  });

  it('releases projects owned by a window when it is removed', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    reg.remove(2);
    expect(reg.get(2)).toBeUndefined();
    expect(reg.owners()).toEqual({});
    expect(reg.ownerOf('proj-a')).toBe(1);
  });

  it('returns to the origin window when it is still open', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    expect(reg.returnTargetFor(2)).toBe(1);
  });

  it('falls back to the main window when the origin is gone', () => {
    reg.add({ id: 5, kind: 'main' });
    const other = createWindowRegistry();
    other.add({ id: 1, kind: 'main' });
    other.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 9 });
    expect(other.returnTargetFor(2)).toBe(1);
  });

  it('returns null for an unknown window', () => {
    expect(reg.returnTargetFor(42)).toBeNull();
  });

  it('lists every registered window', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    expect(reg.list().map((w) => w.id).sort()).toEqual([1, 2]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/main/window-registry.test.ts`
Expected: FAIL — `Failed to resolve import "./window-registry"`.

- [ ] **Step 3: Write the implementation**

Create `src/main/window-registry.ts`:

```ts
export type WindowKind = 'main' | 'project';

export interface WindowRecord {
  id: number;
  kind: WindowKind;
  /** Set for `project` windows: the single project the window is dedicated to. */
  projectId?: string;
  /** Set for `project` windows: where the project goes back to on close. */
  originWindowId?: number;
}

export interface WindowRegistry {
  add(record: WindowRecord): void;
  remove(id: number): void;
  get(id: number): WindowRecord | undefined;
  list(): WindowRecord[];
  mainWindowId(): number | null;
  setOwner(projectId: string, windowId: number): void;
  clearOwner(projectId: string): void;
  ownerOf(projectId: string): number | null;
  owners(): Record<string, number>;
  returnTargetFor(windowId: number): number | null;
}

/**
 * Tracks open windows and which window owns which project. Ownership is
 * exclusive: a project belongs to exactly one window. Only non-main ownership
 * is stored — anything unlisted belongs to the main window, which keeps the
 * broadcast payload small and makes "no windows opened yet" the empty map.
 */
export function createWindowRegistry(): WindowRegistry {
  const windows = new Map<number, WindowRecord>();
  const ownership = new Map<string, number>();

  function mainWindowId(): number | null {
    for (const record of windows.values()) {
      if (record.kind === 'main') return record.id;
    }
    return null;
  }

  return {
    add(record) {
      windows.set(record.id, record);
    },

    remove(id) {
      windows.delete(id);
      for (const [projectId, windowId] of ownership) {
        if (windowId === id) ownership.delete(projectId);
      }
    },

    get(id) {
      return windows.get(id);
    },

    list() {
      return [...windows.values()];
    },

    mainWindowId,

    setOwner(projectId, windowId) {
      if (windowId === mainWindowId()) ownership.delete(projectId);
      else ownership.set(projectId, windowId);
    },

    clearOwner(projectId) {
      ownership.delete(projectId);
    },

    ownerOf(projectId) {
      return ownership.get(projectId) ?? mainWindowId();
    },

    owners() {
      return Object.fromEntries(ownership);
    },

    returnTargetFor(windowId) {
      const record = windows.get(windowId);
      if (!record) return null;
      if (record.originWindowId !== undefined && windows.has(record.originWindowId)) {
        return record.originWindowId;
      }
      return mainWindowId();
    },
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/main/window-registry.test.ts`
Expected: PASS — 11 tests.

- [ ] **Step 5: Commit**

```bash
git add src/main/window-registry.ts src/main/window-registry.test.ts
git commit -m "feat(main): add window registry with exclusive project ownership"
```

---

## Task 3: Terminal snapshot conversion

The display metadata for a terminal (name, order, server flag) lives only in the sending renderer's store. A transfer carries it as a snapshot. This task adds the type and the pure conversion in both directions.

**Files:**
- Modify: `src/shared/types.ts`
- Create: `src/shared/terminal-snapshot.ts`
- Test: `src/shared/terminal-snapshot.test.ts`

**Interfaces:**
- Consumes: `TerminalInstance`, `ShellType`, `TerminalStatus` from `@shared/types`.
- Produces: `TerminalSnapshot` (in `types.ts`), and from `terminal-snapshot.ts`:
  `toSnapshot(t: TerminalInstance): TerminalSnapshot`,
  `fromSnapshot(s: TerminalSnapshot): TerminalInstance`.

- [ ] **Step 1: Add the shared type**

In `src/shared/types.ts`, immediately after the `TerminalConfig` interface (around line 44-52), add:

```ts
/**
 * A terminal handed from one window to another. Carries the display metadata
 * that only the sending renderer knows, keyed by the live PTY id so the
 * receiving window adopts the running process instead of spawning a new one.
 */
export interface TerminalSnapshot {
  id: string;
  projectId: string;
  status: TerminalStatus;
  exitCode: number | null;
  cwd: string;
  shell: ShellType;
  isServer: boolean;
  name: string;
  nameSource: 'auto' | 'user';
  createdAt: number;
}
```

- [ ] **Step 2: Write the failing test**

Create `src/shared/terminal-snapshot.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { toSnapshot, fromSnapshot } from './terminal-snapshot';
import type { TerminalInstance } from './types';

const instance: TerminalInstance = {
  id: 'term-3',
  projectId: 'proj-a',
  status: 'running',
  exitCode: null,
  cwd: 'C:\\Projetos\\app',
  shell: 'pwsh',
  isServer: false,
  name: 'PS 1',
  nameSource: 'auto',
  createdAt: 1700000000000,
  busy: true,
  waiting: false,
  claudeStatus: 'busy',
  claudeSessionId: 'sess-1',
  claudeTitle: 'Fixing the build',
};

describe('toSnapshot', () => {
  it('keeps the identity and display fields', () => {
    expect(toSnapshot(instance)).toEqual({
      id: 'term-3',
      projectId: 'proj-a',
      status: 'running',
      exitCode: null,
      cwd: 'C:\\Projetos\\app',
      shell: 'pwsh',
      isServer: false,
      name: 'PS 1',
      nameSource: 'auto',
      createdAt: 1700000000000,
    });
  });

  it('drops derived Claude state, which the receiving window rebuilds', () => {
    const snapshot = toSnapshot(instance) as Record<string, unknown>;
    expect(snapshot.claudeStatus).toBeUndefined();
    expect(snapshot.claudeSessionId).toBeUndefined();
    expect(snapshot.busy).toBeUndefined();
  });
});

describe('fromSnapshot', () => {
  it('rebuilds an instance with derived state reset', () => {
    expect(fromSnapshot(toSnapshot(instance))).toEqual({
      id: 'term-3',
      projectId: 'proj-a',
      status: 'running',
      exitCode: null,
      cwd: 'C:\\Projetos\\app',
      shell: 'pwsh',
      isServer: false,
      name: 'PS 1',
      nameSource: 'auto',
      createdAt: 1700000000000,
      busy: false,
      waiting: false,
    });
  });

  it('round-trips the snapshot fields unchanged', () => {
    const snapshot = toSnapshot(instance);
    expect(toSnapshot(fromSnapshot(snapshot))).toEqual(snapshot);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run src/shared/terminal-snapshot.test.ts`
Expected: FAIL — `Failed to resolve import "./terminal-snapshot"`.

- [ ] **Step 4: Write the implementation**

Create `src/shared/terminal-snapshot.ts`:

```ts
import type { TerminalInstance, TerminalSnapshot } from './types';

/**
 * Reduce a live terminal to what another window needs to display it. Derived
 * state (busy/waiting, Claude status and title) is deliberately dropped: the
 * receiving window recomputes it from its own session scan and output
 * heuristics, and carrying a stale value across would strand the tab.
 */
export function toSnapshot(t: TerminalInstance): TerminalSnapshot {
  return {
    id: t.id,
    projectId: t.projectId,
    status: t.status,
    exitCode: t.exitCode,
    cwd: t.cwd,
    shell: t.shell,
    isServer: t.isServer,
    name: t.name,
    nameSource: t.nameSource,
    createdAt: t.createdAt,
  };
}

export function fromSnapshot(s: TerminalSnapshot): TerminalInstance {
  return {
    id: s.id,
    projectId: s.projectId,
    status: s.status,
    exitCode: s.exitCode,
    cwd: s.cwd,
    shell: s.shell,
    isServer: s.isServer,
    name: s.name,
    nameSource: s.nameSource,
    createdAt: s.createdAt,
    busy: false,
    waiting: false,
  };
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/shared/terminal-snapshot.test.ts`
Expected: PASS — 4 tests.

- [ ] **Step 6: Typecheck and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

```bash
git add src/shared/types.ts src/shared/terminal-snapshot.ts src/shared/terminal-snapshot.test.ts
git commit -m "feat(shared): add terminal snapshot type and conversion"
```

---

## Task 4: Re-targetable PTYs with scrollback

Make a running PTY able to change which window it sends to, and retain its output so a newly attached window can be replayed into.

**Files:**
- Modify: `src/main/pty-manager.ts`

**Interfaces:**
- Consumes: `createScrollbackBuffer`, `SCROLLBACK_LIMIT_BYTES` from Task 1.
- Produces:
  `attachWindow(id: string, win: BrowserWindow): boolean` — returns `true` when the owner changed and history was replayed.
  `listByProject(projectId: string): string[]` — live terminal ids for a project.

- [ ] **Step 1: Add the imports and extend `PtyEntry`**

In `src/main/pty-manager.ts`, add after the existing imports (line 5):

```ts
import { createScrollbackBuffer, SCROLLBACK_LIMIT_BYTES, type ScrollbackBuffer } from './scrollback-buffer';
```

Replace the `PtyEntry` interface (lines 9-17) with:

```ts
interface PtyEntry {
  id: string;
  projectId: string;
  process: ReturnType<typeof pty.spawn>;
  status: TerminalStatus;
  exitCode: number | null;
  cwd: string;
  shellType: ShellType;
  /**
   * Resolved at send time rather than captured in the listener closures, so a
   * terminal can be handed to another window without restarting the process.
   */
  win: BrowserWindow;
  history: ScrollbackBuffer;
}
```

- [ ] **Step 2: Send through the entry and record history**

In `spawn`, replace the entry construction and the two listeners (lines 155-183) with:

```ts
  const entry: PtyEntry = {
    id,
    projectId,
    process: proc,
    status: 'running',
    exitCode: null,
    cwd,
    shellType: type,
    win,
    history: createScrollbackBuffer(SCROLLBACK_LIMIT_BYTES),
  };

  proc.onData((data: string) => {
    entry.history.append(data);
    if (!entry.win.isDestroyed()) {
      entry.win.webContents.send(`pty:data:${id}`, data);
    }
  });

  proc.onExit(({ exitCode }: { exitCode: number }) => {
    entry.status = 'exited';
    entry.exitCode = exitCode;
    if (!entry.win.isDestroyed()) {
      entry.win.webContents.send(`pty:status:${id}`, 'exited', exitCode);
    }
  });

  instances.set(id, entry);

  if (!win.isDestroyed()) {
    win.webContents.send(`pty:status:${id}`, 'running', null);
  }

  return id;
}
```

Note the history is appended **before** the destroyed check, so output produced while no window is listening is still retained for the next attach.

- [ ] **Step 3: Add `attachWindow` and `listByProject`**

Append to `src/main/pty-manager.ts`, before `killAll`:

```ts
/**
 * Point a running terminal at `win` and replay its retained output into it.
 * Called by a renderer once its pane has subscribed to `pty:data:<id>`, so the
 * replay and any subsequent live output arrive in order on the same channel.
 * Attaching the window that already owns the terminal is a no-op — that is the
 * normal case for a terminal this window just spawned, which must not be
 * replayed on top of what it already received.
 */
export function attachWindow(id: string, win: BrowserWindow): boolean {
  const entry = instances.get(id);
  if (!entry) return false;
  if (entry.win === win) return false;
  entry.win = win;
  if (win.isDestroyed()) return false;
  const history = entry.history.read();
  if (history) win.webContents.send(`pty:data:${id}`, history);
  win.webContents.send(`pty:status:${id}`, entry.status, entry.exitCode);
  return true;
}

export function listByProject(projectId: string): string[] {
  const ids: string[] = [];
  for (const entry of instances.values()) {
    if (entry.projectId === projectId) ids.push(entry.id);
  }
  return ids;
}
```

- [ ] **Step 4: Clear history on kill**

In `kill` (lines 210-220), add the buffer reset so a killed terminal cannot be replayed. Replace the body with:

```ts
export function kill(id: string) {
  const entry = instances.get(id);
  if (entry) {
    entry.history.clear();
    try {
      entry.process.kill();
    } catch {
      // already dead
    }
  }
  instances.delete(id);
}
```

- [ ] **Step 5: Typecheck**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

- [ ] **Step 6: Run the full test suite**

Run: `npm test`
Expected: PASS — 4 previously existing files plus `scrollback-buffer` and `window-registry`, all green.

- [ ] **Step 7: Commit**

```bash
git add src/main/pty-manager.ts
git commit -m "feat(main): let a running pty be re-attached to another window with replay"
```

---

## Task 5: Re-targetable Claude terminals

`claude-manager` destructures `win` once at launch, so its events cannot follow the entry to a new window. Resolve it at send time and add the same attach entry point. Claude panes rebuild their transcript from the persisted session, so there is no raw-text replay here.

**Files:**
- Modify: `src/main/claude-manager.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `attachWindow(id: string, win: BrowserWindow): boolean`.

- [ ] **Step 1: Resolve the window at send time**

In `launchProcess`, replace the destructuring at line 47:

```ts
  const { id, win } = entry;
```

with:

```ts
  const { id } = entry;
  // Resolved per send rather than captured, so `attachWindow` can hand this
  // session to a different window without relaunching the process.
  const send = (payload: unknown) => {
    if (entry.win.isDestroyed()) return;
    entry.win.webContents.send(`claude:event:${id}`, payload);
  };
```

- [ ] **Step 2: Route every event through `send`**

In the same function, replace the guard at line 51:

```ts
    if (win.isDestroyed()) return;
```

with:

```ts
    if (entry.win.isDestroyed()) return;
```

Then replace every remaining `win.webContents.send(`claude:event:${id}`, {` … `});` call (at lines 62, 68, 84, 90, 96, 105, 113, 131) with `send({` … `});`, keeping each payload object exactly as it is. For example line 62-66 becomes:

```ts
          send({
            type: 'text',
            text: entry.streamingText,
            partial: true,
          });
```

Verify none remain: `grep -n "win.webContents.send" src/main/claude-manager.ts` must print nothing.

- [ ] **Step 3: Add `attachWindow`**

Append to `src/main/claude-manager.ts`, before `killAll`:

```ts
/**
 * Point a Claude session at `win`. Unlike a PTY there is no text buffer to
 * replay — the receiving pane rehydrates its transcript from the persisted
 * session file — so this only re-targets future events.
 */
export function attachWindow(id: string, win: BrowserWindow): boolean {
  const entry = instances.get(id);
  if (!entry) return false;
  if (entry.win === win) return false;
  entry.win = win;
  return true;
}
```

- [ ] **Step 4: Typecheck and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

```bash
git add src/main/claude-manager.ts
git commit -m "feat(main): resolve claude event target at send time and allow re-attach"
```

---

## Task 6: Window manager

Bind the pure registry to real `BrowserWindow`s: create windows, keep the ownership broadcast in sync, and handle close so a project window returns its project instead of killing it.

**Files:**
- Create: `src/main/window-manager.ts`
- Modify: `src/shared/types.ts`

**Interfaces:**
- Consumes: `createWindowRegistry` (Task 2), `TerminalSnapshot` (Task 3), `ptyManager.attachWindow` / `listByProject` (Task 4), `claudeManager.attachWindow` (Task 5).
- Produces:
  `createMainWindow(): BrowserWindow`,
  `createProjectWindow(projectId: string, originWindowId: number, terminals: TerminalSnapshot[]): BrowserWindow`,
  `transferProject(projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]): boolean`,
  `takePendingAdoption(windowId: number): AdoptPayload | null`,
  `attachProjectTerminals(projectId: string, win: BrowserWindow): void`,
  `getRegistry(): WindowRegistry`,
  `allWindows(): BrowserWindow[]`,
  `broadcastOwnership(): void`,
  `isMainWindow(win: BrowserWindow): boolean`.

- [ ] **Step 1: Add the shared payload types**

In `src/shared/types.ts`, after the `TerminalSnapshot` interface added in Task 3, add:

```ts
/** Ownership snapshot pushed to every window whenever it changes. */
export interface WindowOwnership {
  selfWindowId: number;
  mainWindowId: number | null;
  /** projectId → owning windowId. A project absent here belongs to the main window. */
  owners: Record<string, number>;
}

/** What a window receives when a project is handed to it. */
export interface AdoptPayload {
  projectId: string;
  terminals: TerminalSnapshot[];
}
```

- [ ] **Step 2: Write the window manager**

Create `src/main/window-manager.ts`:

```ts
import { BrowserWindow } from 'electron';
import path from 'path';
import { createWindowRegistry, type WindowRegistry } from './window-registry';
import * as ptyManager from './pty-manager';
import * as claudeManager from './claude-manager';
import type { AdoptPayload, TerminalSnapshot, WindowOwnership } from '@shared/types';

const registry = createWindowRegistry();
const browserWindows = new Map<number, BrowserWindow>();

/**
 * Payload waiting for a window to ask for it. A window pulls rather than being
 * pushed, so a freshly created window can collect its project as soon as its
 * renderer is ready without the main process having to guess when that is.
 */
const pendingAdoptions = new Map<number, AdoptPayload>();

/**
 * The most recent terminal snapshot each project's owner reported. A window
 * that is closing cannot be queried synchronously, so the last snapshot it
 * reported is what gets handed to the window receiving the project.
 */
const lastReportedSnapshots = new Map<string, TerminalSnapshot[]>();

export function getRegistry(): WindowRegistry {
  return registry;
}

export function allWindows(): BrowserWindow[] {
  return [...browserWindows.values()].filter((w) => !w.isDestroyed());
}

export function isMainWindow(win: BrowserWindow): boolean {
  return registry.get(win.id)?.kind === 'main';
}

export function broadcastOwnership() {
  const owners = registry.owners();
  const mainWindowId = registry.mainWindowId();
  for (const win of allWindows()) {
    const payload: WindowOwnership = { selfWindowId: win.id, mainWindowId, owners };
    win.webContents.send('window:ownership-changed', payload);
  }
}

function loadRenderer(win: BrowserWindow, query: Record<string, string>) {
  const search = new URLSearchParams(query).toString();
  if (process.env.NODE_ENV === 'development') {
    win.loadURL(`http://localhost:5173${search ? `?${search}` : ''}`);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'), { query });
  }
}

function baseOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    title: 'Mekan Terminal',
    backgroundColor: '#0e0e10',
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
}

function wireCommonEvents(win: BrowserWindow) {
  win.on('maximize', () => win.webContents.send('window:maximized-change', true));
  win.on('unmaximize', () => win.webContents.send('window:maximized-change', false));
}

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow(baseOptions());
  registry.add({ id: win.id, kind: 'main' });
  browserWindows.set(win.id, win);
  wireCommonEvents(win);
  win.on('closed', () => {
    registry.remove(win.id);
    browserWindows.delete(win.id);
    pendingAdoptions.delete(win.id);
  });
  loadRenderer(win, {});
  return win;
}

export function createProjectWindow(
  projectId: string,
  originWindowId: number,
  terminals: TerminalSnapshot[],
): BrowserWindow {
  const win = new BrowserWindow(baseOptions());
  registry.add({ id: win.id, kind: 'project', projectId, originWindowId });
  browserWindows.set(win.id, win);
  registry.setOwner(projectId, win.id);
  pendingAdoptions.set(win.id, { projectId, terminals });
  wireCommonEvents(win);

  // Closing a dedicated window hands its project back rather than ending its
  // terminals. The processes live in the main process, so returning them is
  // just re-pointing them at the target window once it asks.
  win.on('close', () => {
    const target = registry.returnTargetFor(win.id);
    const record = registry.get(win.id);
    if (target !== null && record?.projectId) {
      const targetWin = browserWindows.get(target);
      if (targetWin && !targetWin.isDestroyed()) {
        transferProject(record.projectId, target, lastReportedSnapshots.get(record.projectId) ?? []);
      }
    }
  });

  win.on('closed', () => {
    registry.remove(win.id);
    browserWindows.delete(win.id);
    pendingAdoptions.delete(win.id);
    broadcastOwnership();
  });

  loadRenderer(win, { window: 'project', projectId });
  broadcastOwnership();
  return win;
}

export function recordSnapshot(projectId: string, terminals: TerminalSnapshot[]) {
  lastReportedSnapshots.set(projectId, terminals);
}

export function transferProject(
  projectId: string,
  targetWindowId: number,
  terminals: TerminalSnapshot[],
): boolean {
  const targetWin = browserWindows.get(targetWindowId);
  if (!targetWin || targetWin.isDestroyed()) return false;
  registry.setOwner(projectId, targetWindowId);
  recordSnapshot(projectId, terminals);
  pendingAdoptions.set(targetWindowId, { projectId, terminals });
  targetWin.webContents.send('window:adopt-available', projectId);
  broadcastOwnership();
  return true;
}

export function takePendingAdoption(windowId: number): AdoptPayload | null {
  const payload = pendingAdoptions.get(windowId) ?? null;
  pendingAdoptions.delete(windowId);
  return payload;
}

/**
 * Re-point every live terminal of a project at `win`. Individual panes attach
 * themselves once subscribed; this is the sweep for terminals whose panes are
 * not mounted (background or server terminals), so their output is not sent to
 * a window that no longer displays them.
 */
export function attachProjectTerminals(projectId: string, win: BrowserWindow) {
  for (const id of ptyManager.listByProject(projectId)) {
    ptyManager.attachWindow(id, win);
  }
  claudeManager.attachWindow(projectId, win);
}
```

- [ ] **Step 3: Fix the Claude sweep**

`claudeManager.attachWindow` takes a terminal id, not a project id. Add a `listByProject` to `claude-manager.ts` mirroring the PTY one — append before `killAll`:

```ts
export function listByProject(projectId: string): string[] {
  const ids: string[] = [];
  for (const entry of instances.values()) {
    if (entry.projectId === projectId) ids.push(entry.id);
  }
  return ids;
}
```

Then in `window-manager.ts` replace the last line of `attachProjectTerminals`:

```ts
  claudeManager.attachWindow(projectId, win);
```

with:

```ts
  for (const id of claudeManager.listByProject(projectId)) {
    claudeManager.attachWindow(id, win);
  }
```

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/main/window-manager.ts src/main/claude-manager.ts src/shared/types.ts
git commit -m "feat(main): add window manager for dedicated project windows"
```

---

## Task 7: Window IPC and multi-window main process

Wire the manager into `index.ts`, make the window-control channels resolve the sender's window, and expose the new channels.

**Files:**
- Create: `src/main/ipc/window.ts`
- Modify: `src/main/index.ts`, `src/main/ipc/terminal.ts`, `src/main/ipc/claude.ts`, `src/main/ipc/claude-sessions.ts`, `src/main/preload.ts`, `src/shared/types.ts`

**Interfaces:**
- Consumes: everything from Task 6.
- Produces the IPC surface: `window:open-project`, `window:transfer-project`, `window:request-adopt`, `window:report-snapshot`, `window:ownership`, `pty:attach`, `claude:attach`; and pushes `window:ownership-changed`, `window:adopt-available`.

- [ ] **Step 1: Write the window IPC module**

Create `src/main/ipc/window.ts`:

```ts
import { ipcMain, BrowserWindow } from 'electron';
import * as windowManager from '../window-manager';
import type { AdoptPayload, TerminalSnapshot, WindowOwnership } from '@shared/types';

function senderWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

export function register() {
  ipcMain.handle('window:open-project', (event, projectId: string, terminals: TerminalSnapshot[]) => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    const registry = windowManager.getRegistry();
    // Refuse to hand out a project this window does not own; the caller
    // re-syncs from the next ownership broadcast.
    if (registry.ownerOf(projectId) !== win.id) return false;
    windowManager.recordSnapshot(projectId, terminals);
    windowManager.createProjectWindow(projectId, win.id, terminals);
    return true;
  });

  ipcMain.handle(
    'window:transfer-project',
    (event, projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]) => {
      const win = senderWindow(event);
      if (!win) throw new Error('No window');
      const registry = windowManager.getRegistry();
      if (registry.ownerOf(projectId) !== win.id) return false;
      return windowManager.transferProject(projectId, targetWindowId, terminals);
    },
  );

  ipcMain.handle('window:request-adopt', (event): AdoptPayload | null => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    const payload = windowManager.takePendingAdoption(win.id);
    if (!payload) return null;
    windowManager.attachProjectTerminals(payload.projectId, win);
    return payload;
  });

  ipcMain.on('window:report-snapshot', (_event, projectId: string, terminals: TerminalSnapshot[]) => {
    windowManager.recordSnapshot(projectId, terminals);
  });

  ipcMain.handle('window:ownership', (event): WindowOwnership => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    const registry = windowManager.getRegistry();
    return {
      selfWindowId: win.id,
      mainWindowId: registry.mainWindowId(),
      owners: registry.owners(),
    };
  });
}
```

- [ ] **Step 2: Add the attach channels**

In `src/main/ipc/terminal.ts`, add inside `register()`:

```ts
  ipcMain.on('pty:attach', (event, terminalId: string) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    ptyManager.attachWindow(terminalId, win);
  });
```

In `src/main/ipc/claude.ts`, add inside `register()` (import `BrowserWindow` from `electron` if it is not already imported):

```ts
  ipcMain.on('claude:attach', (event, terminalId: string) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    claudeManager.attachWindow(terminalId, win);
  });
```

- [ ] **Step 3: Broadcast Claude sessions to every window**

Replace `src/main/ipc/claude-sessions.ts` entirely:

```ts
import { startScanning, stopScanning } from '../claude-sessions';
import * as windowManager from '../window-manager';
import type { ClaudeSession } from '@shared/types';

export function register() {
  startScanning((sessions: ClaudeSession[]) => {
    // Every window scans the same session set; each one correlates only against
    // the terminals it holds, so two windows cannot claim the same session.
    for (const win of windowManager.allWindows()) {
      win.webContents.send('claude-sessions:update', sessions);
    }
  });
}

export function dispose() {
  stopScanning();
}
```

- [ ] **Step 4: Rework `index.ts` for multiple windows**

In `src/main/index.ts`:

Add to the imports:

```ts
import * as windowIpc from './ipc/window';
import * as windowManager from './window-manager';
```

Delete `let mainWindow: BrowserWindow | null = null;` (line 27) and the whole `createWindow()` function (lines 29-60).

In `setupAutoUpdater`, replace the two `mainWindow?.webContents.send(...)` calls (lines 72 and 85) with broadcasts:

```ts
    for (const win of windowManager.allWindows()) win.webContents.send('updater:available', info.version);
```

and

```ts
    for (const win of windowManager.allWindows()) win.webContents.send('updater:downloaded', info.version);
```

Replace the window-control handlers (lines 113-123) with sender-aware versions:

```ts
  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  ipcMain.on('window:flash-if-blurred', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isFocused()) win.flashFrame(true);
  });
```

Replace the registration and startup block (lines 125-127) with:

```ts
  windowIpc.register();
  windowManager.createMainWindow();
  claudeSessionsIpc.register();
  setupAutoUpdater();
```

Leave `before-quit`, `will-quit` and `window-all-closed` (lines 130-141) **exactly as they are.** `window-all-closed` only fires once every window is closed, which is already the wanted behaviour: a dedicated project window closing on its own leaves the main window open, so the app keeps running and its terminals stay alive. Verify by reading the file that these three handlers are unchanged.

- [ ] **Step 5: Extend the preload bridge**

In `src/main/preload.ts`, add to the imports on line 2: `TerminalSnapshot, WindowOwnership, AdoptPayload`.

Add to the `terminal` block, after `restart`:

```ts
    attach: (terminalId: string) => ipcRenderer.send('pty:attach', terminalId),
```

Add to the `claude` block, after `kill`:

```ts
    attach: (terminalId: string) => ipcRenderer.send('claude:attach', terminalId),
```

Replace the `window` block with:

```ts
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    flashIfBlurred: () => ipcRenderer.send('window:flash-if-blurred'),
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
      ipcRenderer.on('window:maximized-change', listener);
      return () => ipcRenderer.removeListener('window:maximized-change', listener);
    },
    openProject: (projectId: string, terminals: TerminalSnapshot[]) =>
      ipcRenderer.invoke('window:open-project', projectId, terminals),
    transferProject: (projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]) =>
      ipcRenderer.invoke('window:transfer-project', projectId, targetWindowId, terminals),
    requestAdopt: () => ipcRenderer.invoke('window:request-adopt'),
    reportSnapshot: (projectId: string, terminals: TerminalSnapshot[]) =>
      ipcRenderer.send('window:report-snapshot', projectId, terminals),
    ownership: () => ipcRenderer.invoke('window:ownership'),
    onOwnershipChanged: (callback: (state: WindowOwnership) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: WindowOwnership) => callback(state);
      ipcRenderer.on('window:ownership-changed', listener);
      return () => ipcRenderer.removeListener('window:ownership-changed', listener);
    },
    onAdoptAvailable: (callback: (projectId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, projectId: string) => callback(projectId);
      ipcRenderer.on('window:adopt-available', listener);
      return () => ipcRenderer.removeListener('window:adopt-available', listener);
    },
  },
```

- [ ] **Step 6: Extend `IpcApi`**

In `src/shared/types.ts`, add `attach(terminalId: string): void;` to the `terminal` block and to the `claude` block, and replace the `window` block with:

```ts
  window: {
    minimize(): void;
    maximize(): void;
    close(): void;
    flashIfBlurred(): void;
    onMaximizedChange(callback: (maximized: boolean) => void): () => void;
    openProject(projectId: string, terminals: TerminalSnapshot[]): Promise<boolean>;
    transferProject(projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]): Promise<boolean>;
    requestAdopt(): Promise<AdoptPayload | null>;
    reportSnapshot(projectId: string, terminals: TerminalSnapshot[]): void;
    ownership(): Promise<WindowOwnership>;
    onOwnershipChanged(callback: (state: WindowOwnership) => void): () => void;
    onAdoptAvailable(callback: (projectId: string) => void): () => void;
  };
```

- [ ] **Step 7: Typecheck, build and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

Run: `npm run build`
Expected: both Vite builds succeed with no errors.

```bash
git add src/main src/shared/types.ts
git commit -m "feat(main): add window ipc and make the main process multi-window"
```

---

## Task 8: Renderer ownership store

**Files:**
- Create: `src/renderer/stores/windows.ts`
- Modify: `src/renderer/App.tsx`

**Interfaces:**
- Consumes: `window.mekan.window.ownership` / `onOwnershipChanged`.
- Produces: `useWindowsStore` with `selfWindowId: number | null`, `mainWindowId: number | null`, `owners: Record<string, number>`, `init(): Promise<void>`, `setOwnership(state: WindowOwnership): void`, `isOwnedByOtherWindow(projectId: string): boolean`, `ownerOf(projectId: string): number | null`.

- [ ] **Step 1: Write the store**

Create `src/renderer/stores/windows.ts`:

```ts
import { create } from 'zustand';
import type { WindowOwnership } from '@shared/types';

interface WindowsState {
  selfWindowId: number | null;
  mainWindowId: number | null;
  /** projectId → owning windowId. Absent means the main window owns it. */
  owners: Record<string, number>;

  init(): Promise<void>;
  setOwnership(state: WindowOwnership): void;
  ownerOf(projectId: string): number | null;
  isOwnedByOtherWindow(projectId: string): boolean;
}

export const useWindowsStore = create<WindowsState>((set, get) => ({
  selfWindowId: null,
  mainWindowId: null,
  owners: {},

  async init() {
    const state = await window.mekan.window.ownership();
    set({
      selfWindowId: state.selfWindowId,
      mainWindowId: state.mainWindowId,
      owners: state.owners,
    });
  },

  setOwnership(state) {
    set({
      selfWindowId: state.selfWindowId,
      mainWindowId: state.mainWindowId,
      owners: state.owners,
    });
  },

  ownerOf(projectId) {
    const { owners, mainWindowId } = get();
    return owners[projectId] ?? mainWindowId;
  },

  isOwnedByOtherWindow(projectId) {
    const { selfWindowId } = get();
    if (selfWindowId === null) return false;
    const owner = get().ownerOf(projectId);
    return owner !== null && owner !== selfWindowId;
  },
}));
```

- [ ] **Step 2: Subscribe in `App.tsx`**

In `src/renderer/App.tsx`, add the import:

```ts
import { useWindowsStore } from './stores/windows';
```

Inside the first `useEffect` (line 19), add before the `return`:

```ts
    useWindowsStore.getState().init();
    const offOwnership = window.mekan.window.onOwnershipChanged((state) => {
      useWindowsStore.getState().setOwnership(state);
    });
```

and add `offOwnership();` to the cleanup on line 31:

```ts
    return () => { offMaximized(); offAvailable(); offDownloaded(); unsubscribeSessions(); offOwnership(); };
```

- [ ] **Step 3: Typecheck and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

```bash
git add src/renderer/stores/windows.ts src/renderer/App.tsx
git commit -m "feat(renderer): track project window ownership"
```

---

## Task 9: Adopt and release in the terminals store

**Files:**
- Modify: `src/renderer/stores/terminals.ts`

**Interfaces:**
- Consumes: `toSnapshot` / `fromSnapshot` (Task 3), `TerminalSnapshot`.
- Produces on `useTerminalsStore`:
  `adoptTerminals(projectId: string, snapshots: TerminalSnapshot[]): void`,
  `releaseProject(projectId: string): void`,
  `snapshotProject(projectId: string): TerminalSnapshot[]`.

- [ ] **Step 1: Add the imports**

In `src/renderer/stores/terminals.ts`, extend the type import on line 2 with `TerminalSnapshot`, and add:

```ts
import { toSnapshot, fromSnapshot } from '@shared/terminal-snapshot';
```

- [ ] **Step 2: Declare the actions on the interface**

In `interface TerminalsState`, after `reorderTerminals`, add:

```ts
  adoptTerminals(projectId: string, snapshots: TerminalSnapshot[]): void;
  releaseProject(projectId: string): void;
  snapshotProject(projectId: string): TerminalSnapshot[];
```

- [ ] **Step 3: Implement the actions**

In the store body, after `reorderTerminals`, add:

```ts
  adoptTerminals(projectId, snapshots) {
    // The processes are already running in the main process; this only
    // rebuilds the view of them. No spawn, no layout write — the layout on
    // disk is unchanged by a move between windows.
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: snapshots.map(fromSnapshot) },
    }));
  },

  releaseProject(projectId) {
    // Drop the project's terminals from this window without killing anything:
    // the receiving window adopts the same live processes.
    for (const t of get().terminals[projectId] || EMPTY) {
      destroyTerminal(t.id);
    }
    set((s) => {
      const { [projectId]: _, ...rest } = s.terminals;
      return { terminals: rest };
    });
  },

  snapshotProject(projectId) {
    return (get().terminals[projectId] || EMPTY).map(toSnapshot);
  },
```

- [ ] **Step 4: Keep the main process snapshot current**

A window that is closed cannot be asked for its terminals, so report the snapshot whenever it changes. In `saveLayout` (line 25), add after the existing `window.mekan.layout.save(...)` call:

```ts
  window.mekan.window.reportSnapshot(projectId, terminals.map(toSnapshot));
```

Move `saveLayout` below the `toSnapshot` import so the reference resolves; it is a module-level function declaration, so hoisting already covers it — no reordering is needed.

- [ ] **Step 5: Typecheck and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

Run: `npm test`
Expected: all suites green.

```bash
git add src/renderer/stores/terminals.ts
git commit -m "feat(renderer): adopt and release a project's terminals between windows"
```

---

## Task 10: Attach terminals after subscribing

Without this, an adopted terminal shows nothing until the process writes again.

**Files:**
- Modify: `src/renderer/stores/terminal-monitor.ts`

**Interfaces:**
- Consumes: `window.mekan.terminal.attach` (Task 7).
- Produces: nothing new.

- [ ] **Step 1: Call attach right after the data subscription**

In `src/renderer/stores/terminal-monitor.ts`, find the `const removeDataListener = window.mekan.terminal.onData(terminalId, (data) => {` block starting at line 149 and locate its closing `});`. Immediately after that closing line, add:

```ts
  // Claim this terminal for this window now that the listener is live. When the
  // terminal already belongs here this is a no-op; when it was just handed over
  // from another window, main replays the retained output on this same channel,
  // so history lands before any subsequent live data.
  window.mekan.terminal.attach(terminalId);
```

- [ ] **Step 2: Remove the leftover debug logging**

While in this file, delete the `// TEMP DEBUG` block at lines 150-156 (the `if (/\x1b\[[0-3]?J|.../.test(data)) { ... }` statement and its comment), leaving `term.write(data);` as the first statement of the callback. It is committed debug output that would now fire on every replay.

- [ ] **Step 3: Typecheck and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

```bash
git add src/renderer/stores/terminal-monitor.ts
git commit -m "feat(renderer): attach terminals to the current window after subscribing"
```

---

## Task 11: Sidebar context menu and badge

**Files:**
- Modify: `src/renderer/components/Sidebar/ProjectItem.tsx`

**Interfaces:**
- Consumes: `useWindowsStore` (Task 8), `snapshotProject` / `releaseProject` (Task 9), `window.mekan.window.openProject` (Task 7).
- Produces: nothing new.

- [ ] **Step 1: Read ownership in the component**

In `src/renderer/components/Sidebar/ProjectItem.tsx`, add the import:

```ts
import { useWindowsStore } from '../../stores/windows';
```

After the existing store hooks (near line 49), add:

```ts
  const owners = useWindowsStore((s) => s.owners);
  const selfWindowId = useWindowsStore((s) => s.selfWindowId);
  const mainWindowId = useWindowsStore((s) => s.mainWindowId);
  const owner = owners[project.id] ?? mainWindowId;
  const inOtherWindow = selfWindowId !== null && owner !== null && owner !== selfWindowId;
  const snapshotProject = useTerminalsStore((s) => s.snapshotProject);
  const releaseProject = useTerminalsStore((s) => s.releaseProject);
```

- [ ] **Step 2: Add the handler**

Add alongside the other handlers (after `handleContextMenu`, around line 108):

```ts
  async function openInNewWindow() {
    const snapshots = snapshotProject(project.id);
    const opened = await window.mekan.window.openProject(project.id, snapshots);
    if (opened) releaseProject(project.id);
  }
```

- [ ] **Step 3: Add the menu entry**

In the context menu portal, insert this button immediately after the `Rename` button (which ends at line 343):

```tsx
          <button
            className="block w-full text-left px-3 py-1.5 text-xs text-zinc-300 hover:bg-surface-3 hover:text-white transition-colors whitespace-nowrap disabled:text-zinc-600 disabled:hover:bg-transparent disabled:hover:text-zinc-600"
            disabled={inOtherWindow}
            onClick={(e) => {
              e.stopPropagation();
              setShowMenu(false);
              openInNewWindow();
            }}
          >
            Open in New Window
          </button>
```

- [ ] **Step 4: Add the badge**

Find the element rendering the project name in the row (the `<span>` holding `project.name`) and render this immediately after it:

```tsx
          {inOtherWindow && (
            <span
              className="ml-1.5 text-zinc-600 flex-shrink-0"
              title="Open in another window"
            >
              <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                <rect x="0.75" y="2.75" width="7.5" height="6.5" rx="1" stroke="currentColor" strokeWidth="1.1" />
                <path d="M4.5 2.75V1.75a1 1 0 0 1 1-1h4.75a1 1 0 0 1 1 1V6.5a1 1 0 0 1-1 1H9.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
              </svg>
            </span>
          )}
```

- [ ] **Step 5: Typecheck and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

```bash
git add src/renderer/components/Sidebar/ProjectItem.tsx
git commit -m "feat(renderer): add open-in-new-window action and other-window badge"
```

---

## Task 12: Empty state in the main window

**Files:**
- Create: `src/renderer/components/TerminalGrid/ProjectInOtherWindow.tsx`
- Modify: `src/renderer/components/TerminalGrid/TerminalGrid.tsx`

**Interfaces:**
- Consumes: `useWindowsStore`, `useTerminalsStore.adoptTerminals`.
- Produces: `<ProjectInOtherWindow projectId={string} />`, and a new `window:claim-project` channel exposed as `window.mekan.window.claimProject(projectId)`.

`window:transfer-project` from Task 7 authorizes the **owner** pushing a project away. "Bring to This Window" is invoked by the window that does *not* own the project, so it needs a pull channel instead. Main can serve it without asking the owning renderer, because every layout change reports a fresh snapshot (Task 9, Step 4).

- [ ] **Step 1: Add the claim path in main**

In `src/main/window-manager.ts`, add after `transferProject`:

```ts
/**
 * Pull a project away from whichever window currently owns it. Used by the
 * "Bring to This Window" action, which by definition runs in a window that is
 * not the owner, so the owner-authorized transfer path does not apply.
 */
export function claimProject(projectId: string, targetWindowId: number): boolean {
  const previousOwner = registry.ownerOf(projectId);
  const terminals = lastReportedSnapshots.get(projectId) ?? [];
  const moved = transferProject(projectId, targetWindowId, terminals);
  if (!moved) return false;
  // A dedicated window that just lost its only project has nothing left to
  // show. destroy() rather than close(): the close handler would try to hand
  // the project back to its origin and undo this claim.
  if (previousOwner !== null && previousOwner !== targetWindowId) {
    const record = registry.get(previousOwner);
    const previousWin = browserWindows.get(previousOwner);
    if (record?.kind === 'project' && previousWin && !previousWin.isDestroyed()) {
      previousWin.destroy();
    }
  }
  return true;
}
```

In `src/main/ipc/window.ts`, add inside `register()`:

```ts
  ipcMain.handle('window:claim-project', (event, projectId: string) => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    return windowManager.claimProject(projectId, win.id);
  });
```

In `src/main/preload.ts`, add inside the `window` block:

```ts
    claimProject: (projectId: string) => ipcRenderer.invoke('window:claim-project', projectId),
```

In `src/shared/types.ts`, add inside `IpcApi.window`:

```ts
    claimProject(projectId: string): Promise<boolean>;
```

- [ ] **Step 2: Write the component**

Create `src/renderer/components/TerminalGrid/ProjectInOtherWindow.tsx`:

```tsx
interface Props {
  projectId: string;
}

/**
 * Shown in place of the terminal grid when the selected project belongs to
 * another window. Bringing it back re-points the same live processes at this
 * window; nothing is restarted.
 */
export default function ProjectInOtherWindow({ projectId }: Props) {
  async function bringHere() {
    await window.mekan.window.claimProject(projectId);
  }

  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center max-w-xs">
        <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mx-auto mb-3">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="text-zinc-700">
            <rect x="2" y="6" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
            <path d="M9 6V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
        <div className="text-sm text-zinc-500 mb-1">This project is open in another window</div>
        <div className="text-xs text-zinc-600 mb-4">Its terminals are still running there.</div>
        <button
          onClick={bringHere}
          className="px-3 py-1.5 text-xs font-medium rounded-md bg-surface-3 text-zinc-300 hover:bg-accent hover:text-white transition-colors"
        >
          Bring to This Window
        </button>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Render the empty state**

In `src/renderer/components/TerminalGrid/TerminalGrid.tsx`, add the imports:

```ts
import { useWindowsStore } from '../../stores/windows';
import ProjectInOtherWindow from './ProjectInOtherWindow';
```

After the existing hooks (around line 49), add:

```ts
  const owners = useWindowsStore((s) => s.owners);
  const selfWindowId = useWindowsStore((s) => s.selfWindowId);
  const mainWindowId = useWindowsStore((s) => s.mainWindowId);
  const owner = activeProjectId ? (owners[activeProjectId] ?? mainWindowId) : null;
  const inOtherWindow = selfWindowId !== null && owner !== null && owner !== selfWindowId;
```

Guard the restore effect at line 74 so a project owned elsewhere is never respawned here — change its first line to:

```ts
    if (!activeProjectId || !activeProjectPath || inOtherWindow || restoringRef.current === activeProjectId) return;
```

and add `inOtherWindow` to that effect's dependency array.

Insert this branch immediately before the existing `if (!activeProjectId || !activeProjectPath)` early return at line 81:

```tsx
  if (activeProjectId && inOtherWindow) {
    return <ProjectInOtherWindow projectId={activeProjectId} />;
  }
```

- [ ] **Step 4: Adopt when main pushes a project back**

In `src/renderer/App.tsx`, inside the same `useEffect` extended in Task 8, add:

```ts
    const offAdopt = window.mekan.window.onAdoptAvailable(async () => {
      const payload = await window.mekan.window.requestAdopt();
      if (!payload) return;
      useTerminalsStore.getState().adoptTerminals(payload.projectId, payload.terminals);
      useProjectsStore.getState().setActiveProject(payload.projectId);
    });
```

Add `offAdopt();` to the cleanup, and add the import:

```ts
import { useProjectsStore } from './stores/projects';
```

- [ ] **Step 5: Typecheck, build and commit**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

Run: `npm run build`
Expected: both builds succeed.

```bash
git add src/renderer src/main src/shared/types.ts
git commit -m "feat(renderer): show an empty state for projects open in another window"
```

---

## Task 13: The dedicated project window

**Files:**
- Create: `src/renderer/ProjectWindowApp.tsx`
- Modify: `src/renderer/main.tsx`

**Interfaces:**
- Consumes: `window.mekan.window.requestAdopt` / `onAdoptAvailable` / `close`, `useTerminalsStore.adoptTerminals`, `useProjectsStore`, `TerminalGrid`.
- Produces: `<ProjectWindowApp projectId={string} />`.

- [ ] **Step 1: Write the shell**

Create `src/renderer/ProjectWindowApp.tsx`:

```tsx
import { useEffect, useState } from 'react';
import TerminalGrid from './components/TerminalGrid/TerminalGrid';
import { useProjectsStore } from './stores/projects';
import { useTerminalsStore } from './stores/terminals';
import { useWindowsStore } from './stores/windows';

interface Props {
  projectId: string;
}

/**
 * The window a single project is opened into. Same terminal grid as the main
 * window, without the sidebar or git panel — the project cannot be switched
 * here, so there is nothing to navigate between.
 */
export default function ProjectWindowApp({ projectId }: Props) {
  const [maximized, setMaximized] = useState(false);
  const load = useProjectsStore((s) => s.load);
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === projectId) ?? null);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);

  useEffect(() => {
    load();
    useWindowsStore.getState().init();
    setActiveProject(projectId);
  }, [load, setActiveProject, projectId]);

  useEffect(() => {
    async function adopt() {
      const payload = await window.mekan.window.requestAdopt();
      if (!payload) return;
      useTerminalsStore.getState().adoptTerminals(payload.projectId, payload.terminals);
    }
    adopt();
    const offAdopt = window.mekan.window.onAdoptAvailable(() => { adopt(); });
    const offMaximized = window.mekan.window.onMaximizedChange(setMaximized);
    const offOwnership = window.mekan.window.onOwnershipChanged((state) => {
      useWindowsStore.getState().setOwnership(state);
    });
    const offSessions = window.mekan.claudeSessions.onUpdate((sessions) => {
      useTerminalsStore.getState().applyClaudeSessions(sessions);
    });
    return () => { offAdopt(); offMaximized(); offOwnership(); offSessions(); };
  }, []);

  return (
    <div className="flex flex-col h-screen w-screen bg-surface-0 text-zinc-200 overflow-hidden">
      <div
        className={`titlebar-drag h-10 bg-gradient-header border-b border-border flex items-center justify-between pl-4 flex-shrink-0 ${maximized ? 'pt-2' : ''}`}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="flex items-center gap-2 min-w-0">
          {project?.logo ? (
            <img src={project.logo} alt="" className="w-5 h-5 rounded object-cover" />
          ) : (
            <div className="w-5 h-5 rounded bg-surface-3 flex items-center justify-center text-xxs text-zinc-500">
              {(project?.name ?? '?').charAt(0).toUpperCase()}
            </div>
          )}
          <span className="text-xs font-semibold text-zinc-400 tracking-wide truncate">
            {project?.name ?? 'Project'}
          </span>
        </div>
        <div className="titlebar-no-drag flex items-center h-full">
          <button
            onClick={() => window.mekan.window.close()}
            className="px-3 h-10 text-xxs text-zinc-500 hover:text-zinc-200 transition-colors cursor-default outline-none"
            title="Return this project to the main window"
          >
            Send to Main Window
          </button>
          <button
            onClick={() => window.mekan.window.minimize()}
            className="w-11 h-10 flex items-center justify-center text-zinc-500 hover:text-zinc-200 hover:bg-white/5 transition-colors cursor-default outline-none"
            title="Minimize"
          >
            <svg width="10" height="1" viewBox="0 0 10 1"><rect width="10" height="1" fill="currentColor" /></svg>
          </button>
          <button
            onClick={() => window.mekan.window.maximize()}
            className="w-11 h-10 flex items-center justify-center text-zinc-500 hover:text-zinc-200 hover:bg-white/5 transition-colors cursor-default outline-none"
            title="Maximize"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="0.5" y="0.5" width="9" height="9" rx="1" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
          <button
            onClick={() => window.mekan.window.close()}
            className="w-11 h-10 flex items-center justify-center text-zinc-500 hover:text-white hover:bg-red-500/80 transition-colors cursor-default outline-none"
            title="Close"
          >
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1L9 9M9 1L1 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0">
        <div className="flex-1 flex flex-col min-w-0 relative">
          <TerminalGrid />
        </div>
      </div>
    </div>
  );
}
```

"Send to Main Window" and "Close" are the same action: closing a project window is what returns the project. The separate button exists so the intent is discoverable.

- [ ] **Step 2: Confirm the projects store action names**

Run: `grep -n "  load(\|setActiveProject(" src/renderer/stores/projects.ts`
Expected: `load(): Promise<void>;` and `setActiveProject(id: string): void;` on the `ProjectsState` interface. These are the names used above — the action is `load`, not `loadProjects`.

- [ ] **Step 3: Route in `main.tsx`**

Replace `src/renderer/main.tsx` with:

```tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ProjectWindowApp from './ProjectWindowApp';
import './styles/globals.css';

const params = new URLSearchParams(window.location.search);
const projectId = params.get('window') === 'project' ? params.get('projectId') : null;

ReactDOM.createRoot(document.getElementById('root')!).render(
  projectId ? <ProjectWindowApp projectId={projectId} /> : <App />,
);
```

- [ ] **Step 4: Typecheck and build**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

Run: `npm run build`
Expected: both builds succeed.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/ProjectWindowApp.tsx src/renderer/main.tsx
git commit -m "feat(renderer): add the dedicated project window shell"
```

---

## Task 14: End-to-end verification

No new code. Confirm the feature works against a running app, since none of the window or PTY behaviour is covered by the node-environment test suite.

**Files:** none.

- [ ] **Step 1: Full check**

Run: `npm test`
Expected: all suites pass, including `scrollback-buffer`, `window-registry`, `terminal-snapshot`.

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

- [ ] **Step 2: Start the app**

Run: `npm run dev` in one terminal, then `npm start` in another once the Vite server is up.

- [ ] **Step 3: Verify the process survives the move**

1. Open a project, start a long-running command in a terminal (`ping -t 8.8.8.8`).
2. Let it print several lines.
3. Right-click the project in the sidebar → **Open in New Window**.

Expected: a new window opens showing that project's terminals. The previously printed lines are present (replayed from the main-process buffer) and `ping` keeps printing new lines without interruption. In the main window the project shows the badge, and selecting it shows "This project is open in another window".

- [ ] **Step 4: Verify bring-back from the main window**

In the main window, select the project and click **Bring to This Window**.

Expected: the dedicated window closes, the project's terminals reappear in the main window with their history, and `ping` is still running.

- [ ] **Step 5: Verify return on close**

Open the project in a new window again, then close that window with its **Close** button.

Expected: the project returns to the main window with terminals alive.

- [ ] **Step 6: Verify quit semantics**

With a dedicated window open, close the main window.

Expected: the app quits and every terminal process ends. Confirm no orphaned `pwsh.exe` / `node-pty` processes remain.

- [ ] **Step 7: Verify Claude status isolation**

With a Claude terminal running in a project opened in a dedicated window, confirm its status dot updates there and that the main window does not show a duplicate status for the same session.

- [ ] **Step 8: Commit any fixes**

If any step required a fix, commit it with a `fix(...)` message describing the observed failure.

---

## Self-Review Notes

Spec coverage check:

| Spec requirement | Task |
| --- | --- |
| Ownership map + broadcast in main | 2, 6, 7 |
| PTY scrollback buffer + re-target | 1, 4 |
| Claude re-target | 5 |
| Terminal snapshot handoff | 3, 9 |
| `window:open-project` / transfer / adopt IPC | 7, 12 |
| Window-aware controls and quit semantics | 7 |
| Claude scanner broadcast to all windows | 7 |
| Context menu entry + badge | 11 |
| Empty state + Bring to This Window | 12 |
| Dedicated window shell + URL routing | 13 |
| Close returns the project to its origin | 6, 14 |

Deviations from the spec, both deliberate:

1. **Per-terminal attach** replaces "replay after adopt" — see *Design refinement over the spec* above. It closes an ordering gap the spec flagged but did not solve.
2. **`window:claim-project`** was added because the spec's single `transfer-project` channel is owner-authorized, which the "Bring to This Window" button (invoked by the *non*-owner) cannot satisfy. Main pulls using the snapshot the owner last reported.

Both should be folded back into the spec if it is kept as living documentation.
