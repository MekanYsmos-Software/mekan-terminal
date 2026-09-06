# Codex GUI Reliability and TUI Parity — Design Spec

## Context

Mekan Terminal already includes a graphical Codex pane backed by the official
`codex app-server` protocol. This improvement keeps that pane and the existing
Codex TUI as separate launch options. It does not introduce conversation
history or replace any terminal workflow.

The design borrows proven interaction and lifecycle patterns from public Codex
GUI clients, especially Codex Pane and codexRS, while staying within Mekan's
existing Electron, React, Zustand, and terminal-grid architecture.

## Goals

- Match Codex TUI behavior when the user sends guidance during an active turn.
- Remove pane lifecycle races during launch, restart, close, remount, resize,
  and project-window handoff.
- Keep focus and scrolling predictable while output streams.
- Bound protocol buffers and high-volume output.
- Add dynamic model, reasoning, permission, and collaboration controls without
  overriding the user's Codex defaults unnecessarily.
- Render file changes directly in the conversation without nested duplicate
  status cards.
- Expand protocol coverage safely as the installed Codex CLI evolves.

## Non-goals

- Restoring, listing, archiving, or persisting Codex GUI conversations.
- Replacing or modifying the Codex TUI.
- Sharing one app-server process between unrelated Codex GUI panes.
- Reimplementing Codex core scheduling or choosing a local injection boundary.
- Showing private reasoning content.

## Active-turn Input

The composer remains usable during a normal active turn. Sending while the
thread is idle uses `turn/start`; sending while a known regular turn is active
uses `turn/steer` with:

- the pane's current `threadId`;
- the current `activeTurnId` as `expectedTurnId`;
- a unique `clientUserMessageId`;
- the same supported text and image input representation as a new turn.

The app-server owns the safe injection point, matching Codex TUI behavior. The
client must not keep a local queue that waits for `turn/completed` and starts a
new turn.

The user message appears optimistically in the conversation. Its client id is
used to reconcile the authoritative `userMessage` item without duplication. A
per-pane submission lock prevents duplicate sends.

If steering fails because the active turn ended, changed, or cannot be steered
(for example review or manual compaction), the optimistic item is marked
unsent or removed, and the exact text and attachments are restored to the
composer. Mekan must not silently start a parallel or replacement turn.

Turn-level selectors are locked while a turn is active because `turn/steer`
does not accept model, effort, permission, or collaboration overrides.

## Inline File Changes

File changes appear at their chronological location in the chat. They do not
use the existing two-level `Changed file` group and `Completed <path>` row.

Each adjacent file-change sequence is rendered as one lightweight inline
activity block:

```text
Edited src/main/example.ts
<colorized diff>

Added src/shared/new-file.ts
<colorized diff>
```

The status is part of the file heading (`Editing`, `Edited`, `Failed`,
`Declined`, or `Interrupted`) rather than a separate completion card. Diffs are
visible immediately and remain associated with the same item id as
`item/started`, patch updates, and `item/completed` arrive. Final completion
data replaces the provisional snapshot in place and never appends another
timeline entry.

Consecutive file changes may share a subtle container for spacing, but there is
no outer summary card, nested row, or extra click before the path and diff are
visible. Command grouping remains compact and collapsible.

## Pane Lifecycle

Each pane manager entry receives a monotonically increasing process generation
for every launch. All process callbacks, protocol events, pending RPC calls,
and server requests are tagged with that generation. Events from an older
generation are ignored after restart or close.

Lifecycle operations follow these rules:

1. Launch and restart are serialized per pane.
2. Only one thread creation and one user submission can be in flight per pane.
3. Closing marks the entry closed before terminating the child so late exit
   callbacks cannot reconnect or mutate it.
4. Restart clears pending approvals and rejects pending calls from the old
   generation before creating a fresh ephemeral thread.
5. An unexpected exit may trigger one bounded automatic restart. Because the
   thread is ephemeral, the new process starts an empty conversation and shows
   a non-fatal notice that the previous active conversation could not be
   recovered.
6. A second failure leaves the pane disconnected with a manual restart action.

## Window Ownership and Hydration

Only the current owning `BrowserWindow` receives pane events. Ownership changes
use an owner generation so events already queued for the old window are
discarded after reassignment.

The manager retains an authoritative compact pane snapshot rather than an
unbounded raw event log. `attach` sends one snapshot with a monotonically
increasing event sequence, followed by incremental events. The renderer ignores
events older than the snapshot sequence and duplicate sequence numbers.

This makes pane remounts and project-window moves deterministic without adding
persistent chat history. Renderer state is removed only when the pane is truly
closed, not when React temporarily unmounts it.

## Focus, Scrolling, and Resize

- Clicking non-interactive empty space in the pane focuses the composer.
- Buttons, links, inputs, selectors, approval cards, code controls, and selected
  transcript text never surrender focus to the composer.
- Completing an inline approval returns focus only when no other interactive
  control has acquired it.
- Spellcheck stays disabled in the code-oriented composer.
- First hydration or remount positions the conversation instantly.
- Live updates scroll smoothly only while the pane is following the tail.
- An upward wheel or scroll gesture detaches tail-follow immediately.
- Reaching the final small bottom gap reattaches tail-follow.
- Pane resize remeasures content without moving a detached reading position.
- Moving or remounting a pane preserves its last scroll position and tail state.

Streaming deltas are coalesced once per animation frame. Long conversations use
windowed rendering or an equivalent bounded DOM strategy that preserves a
stable visible anchor when rows above the viewport change height.

## Protocol and Resource Boundaries

- JSONL parsing enforces a maximum frame size and recovers cleanly from invalid
  lines.
- Command output, stderr diagnostics, warnings, attachments, and diagnostic
  event retention have explicit limits.
- Delta events are coalesced by method, thread, turn, and item before renderer
  delivery.
- Pending RPC requests have timeouts and are rejected when their generation
  ends.
- `currentTime/read` is answered locally with the protocol-defined response.
- Known unregistered capabilities are rejected explicitly and safely.
- Unknown notifications produce a bounded development diagnostic and do not
  create empty generic cards.
- Unsupported server requests receive a validated error response so app-server
  cannot wait indefinitely.

The adapter recognizes all current `ThreadItem` discriminants. Items without a
dedicated visual treatment receive a meaningful compact label, status, and safe
details view rather than an empty object.

## Dynamic Turn Controls

When the pane becomes ready, it requests the installed app-server's available
models and supported settings. The composer toolbar exposes:

- model;
- reasoning effort valid for the selected model;
- approval or permission profile;
- Chat or Plan collaboration mode;
- a review action for uncommitted changes.

Unset controls inherit the user's Codex configuration. Selected values are sent
only on `turn/start`. Changing model resets an invalid effort to that model's
advertised default. Control discovery failures leave the composer usable and
show a bounded notice rather than disconnecting the pane.

## State Flow

```text
app-server process
  -> generation-aware JSON-RPC peer
  -> normalized, bounded pane events
  -> authoritative main-process snapshot + sequence
  -> owning renderer window
  -> per-pane Zustand reducer
  -> inline conversation timeline
```

`item/started`, delta notifications, and `item/completed` always target the
same item id. Reducers update existing items in place; they never infer a new
timeline node from a completion event for an already known item.

## Testing

### Manager and protocol tests

- Active input uses `turn/steer`, not a local queue or second `turn/start`.
- `expectedTurnId`, client id, text, and images are forwarded correctly.
- Duplicate submit calls produce one protocol request.
- A failed steer restores the draft payload and does not start another turn.
- Old-generation data, errors, and exit callbacks are ignored after restart.
- Restart and close settle pending calls and approvals exactly once.
- Window reassignment sends future events only to the new owner.
- Snapshot attachment cannot duplicate an event that races with handoff.
- Frame, delta, stderr, command-output, and diagnostic limits are enforced.
- Supported built-in and unsupported server requests always receive responses.

### Store and component tests

- Provisional and completed file-change events occupy one timeline position.
- File changes render path, integrated status, and visible colorized diff with
  no `Changed file` outer card or `Completed` child row.
- Multiple file changes remain chronological and readable.
- Plain pane clicks focus the composer; controls and text selection do not.
- Initial hydration is instant, live tail-follow is smooth, upward scroll
  detaches it, and returning to the bottom reattaches it.
- Remount, window handoff, and resize preserve scroll and focus rules.
- A 10,000-item synthetic conversation keeps the mounted DOM bounded.
- Model and effort compatibility, permission selection, Plan mode, review, and
  active-turn locking are covered.

### Regression verification

- Existing PowerShell, WSL, Claude, and Codex TUI panes behave unchanged.
- Codex GUI remains ephemeral after close or application restart.
- Full Vitest suite and production main/renderer builds pass.
- A real installed Codex CLI session exercises start, steer during tool work,
  file edits, approval, interrupt, pane resize, restart, and window handoff.

## Delivery Order

1. Flatten inline file changes and complete the existing pane focus tests.
2. Replace local queuing with generation-safe TUI-style steering.
3. Harden process, ownership, hydration, and protocol boundaries.
4. Implement scroll anchoring, delta coalescing, and bounded rendering.
5. Add dynamic model, effort, permission, Plan, and review controls.
6. Run focused tests after each change, then the complete regression and build
   verification.
