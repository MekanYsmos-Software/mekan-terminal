# Codex GUI Panel — Design Spec

## Overview

Add a new **Codex GUI** launch option beside the existing PowerShell and WSL buttons. It opens a rich Codex chat inside a normal Mekan grid slot while leaving the current Codex terminal workflow unchanged.

The integration uses the official `codex app-server` JSON-RPC protocol. The renderer receives structured messages and tool events instead of interpreting terminal escape sequences, allowing command activity to stay compact and expandable.

## Goals

- Add a distinct **Codex GUI** launch button to the terminal launcher.
- Preserve the existing PowerShell, WSL, Claude, and Codex TUI behavior.
- Render user messages and streamed Codex responses as a graphical conversation.
- Collapse consecutive command executions into a single compact activity group.
- Render file changes, MCP calls, approvals, and user-input requests as structured UI.
- Support sending messages and canceling an active turn.
- Respect the user's existing Codex configuration, authentication, model, sandbox, skills, MCP servers, and trusted project instructions.
- Start a new, non-restored conversation every time a Codex GUI pane is opened.

## Non-goals

- Replacing or modifying the Codex TUI.
- Parsing or filtering ANSI output from the Codex TUI.
- Restoring Codex GUI conversations after closing a pane or restarting Mekan.
- Recreating every surface of the official ChatGPT or Codex desktop application.
- Adding model, sandbox, or MCP configuration editors to Mekan.
- Persisting rendered chat messages in `~/.mekan/`.

## User Experience

### Launching

The terminal launch controls show a new **Codex GUI** option beside PowerShell and WSL. Selecting it creates one pane in the existing terminal grid and counts toward the existing six-pane limit.

The current Codex TUI remains available through its existing entry points. The GUI is a separate shell-like pane type rather than a replacement for `codex`.

### Conversation layout

- User messages are right-aligned in subtle message bubbles.
- Codex messages are left-aligned, rendered as Markdown, and support highlighted code blocks.
- The composer stays fixed at the bottom and supports `Enter` to send and `Shift+Enter` for a newline.
- While a turn is active, the send action becomes a cancel action.
- Automatic scrolling pauses when the user scrolls away from the bottom.
- Activity indicators occupy a stable row so streaming does not move the composer.

### Compact tool activity

Tool activity is closed by default and rendered separately from assistant prose.

Consecutive command-execution items are collected into one group for the current turn:

```text
Ran 5 commands                                      >
```

Expanding the group shows one compact row per command. Expanding a command row shows its full command, working directory, status, exit code, duration when available, and captured output. Long output scrolls inside a bounded region instead of expanding the whole conversation.

File-change items use the same pattern:

```text
Changed 3 files                                     >
```

MCP calls and other tool types appear as individual collapsed rows unless several adjacent items share the same tool category, in which case they may use the same grouped presentation.

### Approvals and questions

Server-initiated approval requests appear inline as actionable cards. The renderer shows only decisions advertised by the request. No decision is sent until the user explicitly selects an action.

Supported interactive cards include:

- command execution approval;
- file-change approval;
- permission approval;
- Codex user-input questions;
- MCP elicitation and app-tool confirmation when emitted by the server.

The card becomes read-only after resolution so the transcript accurately reflects the decision.

### Errors

Startup failures render a clear error inside the pane. If `codex` or `app-server` is unavailable, the message suggests using the existing Codex TUI and checking the Codex installation.

An unexpected app-server exit marks the pane as disconnected and offers **Start new conversation**. Restarting creates a new process and thread; it never attempts to restore the failed conversation.

## Architecture

### Process model

Each Codex GUI pane owns one `codex app-server --listen stdio://` child process. A dedicated process keeps pane lifecycle, pending requests, and failure recovery isolated.

The Electron main process:

1. resolves the installed Codex executable;
2. spawns app-server with the pane's project path as its working directory;
3. exchanges newline-delimited JSON-RPC messages over stdin and stdout;
4. performs the required `initialize` / `initialized` handshake;
5. calls `thread/start` with the pane working directory;
6. forwards typed notifications and server requests to the pane's owning window;
7. routes renderer commands back to app-server;
8. terminates the process when the pane closes or the application quits.

`thread/start` does not override the model, sandbox, approval policy, or other user configuration unless a protocol requirement demands an explicit value. This preserves the user's existing Codex settings.

### Main-process boundary

A new `codex-gui-manager` owns all child-process state. Each entry contains:

- Mekan pane id;
- project id and working directory;
- owning `BrowserWindow`;
- child process and JSONL reader;
- active Codex thread and turn ids;
- initialization state;
- pending client requests keyed by JSON-RPC id;
- pending server requests keyed by request id;
- a replayable log of normalized renderer events for in-process window handoff;
- lifecycle state: `starting`, `ready`, `running`, `disconnected`, or `closed`.

The manager is the only layer that understands raw JSON-RPC. It converts protocol objects into a smaller discriminated event union shared with the renderer. Unknown notifications are ignored safely and may be logged in development without failing the pane.

### IPC boundary

The preload exposes a narrow `window.mekan.codexGui` API:

- `spawn(projectId, cwd)`;
- `send(paneId, text)`;
- `interrupt(paneId)`;
- `respond(paneId, requestId, response)`;
- `restart(paneId)`;
- `kill(paneId)`;
- `attach(paneId)` for project-window handoff;
- `onEvent(paneId, callback)`.

All inputs are validated in the main process. The renderer never receives child-process handles and cannot write arbitrary JSON-RPC messages.

### Renderer state

A dedicated Zustand store holds ephemeral state per pane:

- connection and turn status;
- current thread and turn ids for display/debugging only;
- ordered conversation items;
- streaming assistant text;
- tool groups and individual tool statuses;
- pending approvals or user-input requests;
- recoverable error information.

The store is cleared when the pane closes. No store state is serialized to the layout or config store.

### Grid integration

Add a distinct `codex-gui` shell type. It participates in terminal layout, naming, ordering, moving between project windows, and the six-pane limit, but does not create a PTY.

The terminal store routes `codex-gui` lifecycle calls to `window.mekan.codexGui`. `TerminalPane` renders `CodexPane` when the shell type is `codex-gui`; all other shell types retain their current rendering paths.

Because restored history is explicitly out of scope, layout restoration creates a fresh Codex GUI process and conversation for any saved `codex-gui` pane.

## Protocol Mapping

The adapter maps app-server events into renderer concepts:

| App-server event | Renderer behavior |
|---|---|
| `thread/started` | Mark the pane ready and retain the new thread id |
| `turn/started` | Start an active turn and show activity |
| `item/agentMessage/delta` | Append streamed Markdown to the active assistant item |
| `item/started` | Create a structured item such as command, file change, reasoning, or MCP call |
| tool progress/delta events | Update the matching item without adding duplicate rows |
| `item/completed` | Replace provisional item data with the authoritative final item |
| `turn/completed` | Finalize the response and return the composer to idle |
| approval/user-input request | Create a pending interactive card |
| `serverRequest/resolved` | Mark the matching card resolved or removed |
| process exit / protocol error | Mark the pane disconnected and expose restart |

Final `item/completed` data is authoritative. Delta events are used only for responsive rendering.

## Grouping Rules

Grouping is deterministic and limited to one turn:

1. Adjacent `commandExecution` items belong to the same command group.
2. Assistant prose, a user-input request, an approval card, or a different tool category closes the current group.
3. A group label uses `Running N commands` while any member is active and `Ran N commands` after all members finish.
4. A single command may use `Running command` / `Ran command` while preserving the same expandable component.
5. Failed or declined members add a visible failure indicator to the collapsed group.
6. Output is retained in memory for the pane lifetime and visually capped when expanded.

These rules reduce vertical noise without hiding failures or changing the underlying execution.

## Security and Trust

- The manager inherits the normal environment required for Codex authentication but never forwards secrets to the renderer.
- The app-server process runs with the selected project's working directory.
- Existing Codex sandbox, approval, managed policy, and project-trust behavior remains authoritative.
- The renderer may only answer a request that is currently pending for the same pane.
- Duplicate or stale approval responses are rejected.
- External links use the existing safe Electron shell bridge.
- Any rich Markdown rendering must avoid raw HTML execution.

## Lifecycle and Window Handoff

Creating a pane spawns the process and thread before enabling the composer. Closing it interrupts any active turn, terminates the app-server process, removes listeners, and clears renderer state.

When a project moves to another Mekan window, ownership of the manager entry transfers to the receiving `BrowserWindow`, following the same late-bound window pattern used by PTY and Claude managers. The receiving pane subscribes before future events are forwarded, then `attach` replays the manager's normalized event log before live forwarding continues. This preserves the visible conversation without adding chat data to terminal snapshots. The event log exists only for the lifetime of the manager entry and does not survive closing the pane or application.

## Testing

### Unit tests

- JSONL framing and JSON-RPC response correlation.
- Initialization and new-thread handshake.
- Protocol-to-renderer event mapping.
- Command and file-change grouping rules.
- Delta accumulation followed by authoritative completion replacement.
- Stale, duplicate, and cross-pane approval responses.
- Process exit and restart state transitions.
- Terminal snapshot behavior for `codex-gui` panes.
- Launch-option rendering and routing.

### Integration tests

- IPC spawn, send, interrupt, respond, restart, attach, and kill handlers.
- Terminal store creates no PTY for `codex-gui`.
- Closing a pane cleans up the child process and listeners.
- Moving a project window preserves the live pane and visible in-memory transcript.
- Existing PowerShell, WSL, Claude, and Codex TUI launch paths remain unchanged.

### End-to-end verification

- Start a real app-server using the installed Codex CLI.
- Open a Codex GUI pane and complete a simple turn.
- Trigger multiple commands and verify that they render as one collapsed group.
- Expand a command and inspect output and status.
- Exercise at least one approval or user-input request.
- Cancel a running turn and send another message afterward.
- Close and reopen a Codex GUI pane and verify that it starts a new conversation.
- Run the full test suite and production build.

## Expected Files

New modules are expected for the app-server manager, IPC handlers, protocol adapter, Codex GUI store, and Codex GUI React components. Existing shared types, preload bridge, application lifecycle, terminal store, terminal grid, terminal pane, snapshots, and their tests will be extended narrowly to support the new `codex-gui` pane type.

The existing Claude GUI components may supply visual patterns, but Codex protocol state must remain separate because approvals, turns, item lifecycles, and JSON-RPC request correlation differ substantially.
