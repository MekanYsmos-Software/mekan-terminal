# Open Project in a New Window — Design

Date: 2026-07-23

## Summary

Allow a project to be moved from the main window into its own dedicated window, and
back again, without killing or restarting its terminal processes and without losing
their scrollback.

A project is owned by exactly one window at a time. The main process is the authority
on ownership. Windows learn about ownership changes through a broadcast.

## Goals

- Right-click a project in the sidebar → **Open in New Window**.
- The new window is dedicated to that single project: no sidebar, just its terminals.
- In the main window the project is marked as open elsewhere and shows an empty state
  with **Bring to This Window**.
- The dedicated window has **Send to Main Window**.
- Closing the dedicated window returns the project to its origin window.
- Live PTY processes survive every transfer. Scrollback is restored on the receiving side.

## Non-goals (YAGNI)

- The same project open in more than one window at once.
- Persisting the window arrangement across app restarts — on launch every project belongs
  to the main window.
- Dragging a project between windows.

## Current state

- `src/main/index.ts` holds a single `mainWindow` (line 27) built by `createWindow()`
  (line 29). Window-control IPC (lines 113-123) references that singleton.
  `window-all-closed` quits the app; `before-quit` calls `ptyManager.killAll()` and
  `claudeManager.killAll()`.
- `src/main/pty-manager.ts` keeps `instances: Map<string, PtyEntry>`. `spawn(projectId,
  cwd, win, shellType)` captures `win` in the `onData`/`onExit` closures (lines 165-183)
  but does **not** store it on `PtyEntry`, so a running PTY cannot be re-targeted today.
  No output history is retained.
- `src/main/claude-manager.ts` does store `win` on `ClaudeEntry`, and emits structured
  `claude:event:<id>` messages rather than raw text.
- `src/renderer/stores/terminals.ts` holds `terminals: Record<projectId,
  TerminalInstance[]>` for every project in one renderer. Terminal display metadata
  (name, order, `isServer`) lives only here — the layout file stores `TerminalConfig`
  without live PTY ids.
- `src/renderer/components/Sidebar/ProjectItem.tsx` already renders a right-click context
  menu (`handleContextMenu`, line 104; menu at line 327).
- `src/main/ipc/terminal.ts` already resolves the calling window with
  `BrowserWindow.fromWebContents(event.sender)` — the pattern to adopt everywhere.

## Architecture

### Window registry and ownership (main process)

A new module, `src/main/window-manager.ts`, owns:

- A registry of open windows. Each record: `windowId`, `BrowserWindow`, `kind`
  (`'main' | 'project'`), and for project windows `projectId` and `originWindowId`.
- `projectOwners: Map<projectId, windowId>`. A project absent from the map is owned by
  the main window (the default).
- `broadcastOwnership()` — sends the full `Record<projectId, windowId>` map plus each
  window's own id to every open window on `window:ownership-changed`.

Exactly one window has `kind: 'main'`. Its lifetime is the app's lifetime.

### PTY re-targeting and scrollback (main process)

`pty-manager.ts` changes:

- `PtyEntry` gains `win: BrowserWindow` and `history: string[]` (a bounded ring buffer).
- `onData` appends to `history`, trimming from the front so the retained size stays under
  a cap (`SCROLLBACK_LIMIT_BYTES = 256 * 1024`), and sends to `entry.win` rather than a
  captured `win`.
- New `reassignWindow(id, win)`: sets `entry.win = win`. Callers replay history afterwards.
- New `getHistory(id): string` — the concatenated ring buffer.
- New `listByProject(projectId): PtyEntry[]`.

Because `onData` resolves the target through `entry.win` at send time, re-targeting is a
single field assignment; no listener rebinding is needed.

`claude-manager.ts` changes:

- `reassignWindow(id, win)` sets `entry.win`.
- Claude terminals do not replay a raw-text buffer. Their view is rebuilt from the
  session state the manager already tracks (the same path used for resume), emitted to
  the receiving window after re-assignment.

### Transfer protocol

A transfer needs terminal display metadata that only the sending renderer has. The
sending window supplies it as a snapshot:

```ts
interface TerminalSnapshot {
  termId: string
  name: string
  order: number
  shell: ShellType
  isServer: boolean
  cwd: string
  status: TerminalStatus
  nameSource: 'auto' | 'user'
}
```

New IPC:

| Channel | Direction | Purpose |
| --- | --- | --- |
| `window:open-project` | renderer → main (invoke) | `{ projectId, terminals: TerminalSnapshot[] }` — create a dedicated window and transfer ownership to it |
| `window:transfer-project` | renderer → main (invoke) | `{ projectId, terminals, targetWindowId }` — move ownership to an existing window |
| `window:request-adopt` | renderer → main (invoke) | dedicated window asks for its seed payload once mounted |
| `window:ownership-changed` | main → all renderers | full ownership map + receiver's own window id |
| `window:adopt-project` | main → one renderer | `{ project, terminals: TerminalSnapshot[] }` for the receiving window |

Steps for **Open in New Window** (project X, from window A):

1. A collects its `TerminalSnapshot[]` for X and invokes `window:open-project`.
2. Main creates the dedicated window B (`kind: 'project'`, `projectId: X`,
   `originWindowId: A`), records `projectOwners[X] = B`, and broadcasts ownership.
3. A reacts to the broadcast: if X was active it switches to the empty state, unmounts
   X's xterm instances, and drops X from its terminals store. The PTYs stay alive.
4. B mounts and invokes `window:request-adopt`. Main calls `reassignWindow(termId, B)`
   for every PTY of X, then replays each history buffer over `pty:data:<id>` and returns
   the seed payload.
5. B rebuilds its terminals store from the snapshot and subscribes to `pty:data:<id>` /
   `pty:status:<id>`.

Ordering note: main must re-target and replay only after B has subscribed. Replay is
therefore driven by `window:request-adopt`, not by window creation. Output produced
between step 2 and step 4 continues to accumulate in `history`, so nothing is lost — it
simply arrives as part of the replay.

**Bring to This Window** and **Send to Main Window** are the same protocol with the
direction reversed (`window:transfer-project`). When a dedicated window loses its only
project it closes itself.

### Window lifecycle

- Dedicated windows intercept `close`: they transfer the project back to
  `originWindowId` (falling back to the main window if the origin is gone), wait for the
  transfer to be acknowledged, then close. They never call `killAll`.
- `window-all-closed` / `before-quit` keep quitting and killing all PTYs, but only the
  **main** window closing triggers app quit. Closing a dedicated window must not.
- Window-control IPC (`window:minimize`, `window:maximize`, `window:close`,
  `window:flash-if-blurred`) resolves the sender's window via
  `BrowserWindow.fromWebContents(event.sender)` instead of the `mainWindow` singleton.
  `window:maximized-change` is sent per window.

### Claude session scanner

`claude-sessions` currently registers against the single `mainWindow` and broadcasts to
it. It must broadcast to every open window. On the renderer side,
`applyClaudeSessions` correlates sessions across all terminals in the store; each window
now only holds terminals for the projects it owns, so correlation is naturally scoped and
two windows cannot claim the same session.

## Renderer

### Shared ownership state

A small store slice (`stores/windows.ts`): `selfWindowId`, `projectOwners`, and a
selector `isOwnedByOtherWindow(projectId)`. Fed by the `window:ownership-changed`
subscription set up in `App.tsx`.

### Main window UI

- `ProjectItem.tsx`: new context-menu entry **Open in New Window**, disabled when the
  project is already owned by another window. A badge (external-window icon) renders on
  the item when `isOwnedByOtherWindow(project.id)`.
- Selecting such a project sets it active but the terminal area renders a new
  `ProjectInOtherWindow` empty state: explanatory text plus a **Bring to This Window**
  button that focuses the other window as a secondary action.

### Dedicated window UI

A separate renderer entry (`ProjectWindowApp`) chosen at startup from a query parameter
on the loaded URL (`?window=project&projectId=…`):

- The existing frameless title bar, showing the project logo and name, plus a
  **Send to Main Window** action.
- The existing `TerminalGrid` bound to that single project.
- No sidebar, no project list, no git panel switching between projects.

## Error handling

- Transfer requests for a project the caller does not own are rejected; the caller
  re-syncs from the next ownership broadcast.
- If a dedicated window fails to mount or is destroyed before adopting, main returns
  ownership to the origin window and re-targets the PTYs back to it.
- `reassignWindow` on a destroyed window is a no-op guarded by `win.isDestroyed()`;
  output continues to accumulate in `history` until a live window adopts it.
- Replay to a window that closes mid-replay is caught and discarded.

## Testing

- **pty-manager:** history ring buffer respects the byte cap and drops oldest data first;
  `reassignWindow` redirects subsequent `onData` to the new window; `getHistory` returns
  everything written since spawn (within the cap).
- **window-manager:** ownership map transitions for open / transfer / close; origin
  fallback when the origin window is gone; main-window close still quits.
- **Renderer stores:** adopting a snapshot rebuilds `TerminalInstance[]` with names and
  order intact; losing ownership drops the project's terminals without emitting kill
  requests.
- **Manual:** start a long-running process (dev server) in a project, open it in a new
  window, confirm the process is uninterrupted and scrollback is present; send it back;
  close the dedicated window and confirm the project returns with processes alive.

## Files touched

| File | Change |
| --- | --- |
| `src/main/window-manager.ts` | new — window registry, ownership map, broadcasts |
| `src/main/index.ts` | multi-window creation, window-aware controls and quit semantics |
| `src/main/pty-manager.ts` | `win` on `PtyEntry`, history ring buffer, `reassignWindow`, `getHistory`, `listByProject` |
| `src/main/claude-manager.ts` | `reassignWindow`, state re-emit on adopt |
| `src/main/ipc/window.ts` | new — `window:open-project`, `window:transfer-project`, `window:request-adopt` |
| `src/main/ipc/claude-sessions.ts` | broadcast to all windows |
| `src/main/preload.ts` | expose the new `window` API surface |
| `src/shared/types.ts` | `TerminalSnapshot`, ownership payloads, `IpcApi.window` additions |
| `src/renderer/stores/windows.ts` | new — ownership state |
| `src/renderer/stores/terminals.ts` | adopt-from-snapshot and release-project actions |
| `src/renderer/components/Sidebar/ProjectItem.tsx` | context-menu entry + badge |
| `src/renderer/components/ProjectInOtherWindow.tsx` | new — empty state |
| `src/renderer/ProjectWindowApp.tsx` | new — dedicated window shell |
| `src/renderer/main.tsx` | pick the app shell from the URL query |
