# Codex GUI Core Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Codex GUI file edits render as one inline chat event, replace local message queuing with TUI-style `turn/steer`, and harden pane focus, scrolling, process lifecycle, and window handoff.

**Architecture:** Keep one ephemeral app-server process per Codex GUI pane. Normalize protocol activity in Electron main, deliver generation- and sequence-aware state to the owning renderer, and reduce each protocol item into one stable timeline identity. The renderer owns temporary viewport state but does not persist conversation history.

**Tech Stack:** Electron 33, TypeScript 5.7, React 19, Zustand 5, Tailwind CSS, JSON-RPC over JSONL, Vitest 3.

**Spec:** `docs/superpowers/specs/2026-09-06-codex-gui-reliability-tui-parity-design.md`

## Global Constraints

- All UI copy, code comments, identifiers, tests, and commit messages are English.
- Preserve the existing Codex TUI and all non-Codex terminal behavior.
- Every Codex GUI thread remains `ephemeral: true`; do not add history.
- Active-turn input uses app-server `turn/steer`; do not implement a local FIFO queue.
- Never silently replace a failed steer with `turn/start`.
- Preserve unrelated working-tree changes and stage only files named by a task.
- Add no npm dependencies.
- Follow red-green-refactor for every production behavior change.

---

### Task 1: Render file changes once, inline in the chat

**Files:**
- Create: `src/renderer/components/CodexPane/CodexFileChanges.tsx`
- Modify: `src/shared/codex-gui.ts`
- Modify: `src/main/codex-gui-manager.ts`
- Modify: `src/renderer/stores/codex-gui.ts`
- Modify: `src/renderer/components/CodexPane/CodexTimeline.tsx`
- Modify: `src/renderer/components/CodexPane/CodexActivityGroup.tsx`
- Test: `src/renderer/components/CodexPane/CodexPane.test.ts`
- Test: `src/renderer/stores/codex-gui.test.ts`

**Interfaces:**
- Consumes: existing `file-change` items and `file-changes-updated` events.
- Produces: `CodexFileChanges`, `relativeCodexPath(cwd, filePath)`, and a session `cwd` used only for display.

- [ ] **Step 1: Write failing reducer and rendering tests**

Add a reducer test proving `item/started`, patch update, and `item/completed` for the same id create one `timelineOrder` entry:

```ts
it('updates a file change in one stable timeline position', () => {
  const started = reduceCodexGuiEvent(createCodexGuiSession(), {
    type: 'item-upsert',
    item: { id: 'file-1', turnId: 'turn-1', kind: 'file-change', status: 'in-progress', changes: [] },
  });
  const patched = reduceCodexGuiEvent(started, {
    type: 'file-changes-updated', itemId: 'file-1',
    changes: [{ path: 'C:\\Project\\src\\view.tsx', kind: 'update', diff: '-old\n+new' }],
  });
  const completed = reduceCodexGuiEvent(patched, {
    type: 'item-upsert',
    item: { id: 'file-1', turnId: 'turn-1', kind: 'file-change', status: 'completed', changes: patched.items['file-1'].changes },
  });

  expect(completed.timelineOrder).toEqual([{ kind: 'item', id: 'file-1' }]);
});
```

Replace the existing nested file-card assertion with:

```ts
it('renders completed file changes directly in chat without duplicate status layers', () => {
  const session = createCodexGuiSession();
  session.cwd = 'C:\\Project';
  session.timelineOrder = [{ kind: 'item', id: 'file-1' }];
  session.items['file-1'] = {
    id: 'file-1', turnId: 'turn-1', kind: 'file-change', status: 'completed',
    changes: [{ path: 'C:\\Project\\src\\view.tsx', kind: 'update', diff: '-old\n+new' }],
  };

  const html = renderToStaticMarkup(createElement(CodexTimeline, { session, renderRequest: () => null }));
  expect(html).toContain('Edited');
  expect(html).toContain('src\\view.tsx');
  expect(html).toContain('data-diff-line="deletion"');
  expect(html).toContain('data-diff-line="addition"');
  expect(html).not.toContain('Changed file');
  expect(html).not.toMatch(/>Completed</);
});
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npx vitest run src/renderer/stores/codex-gui.test.ts src/renderer/components/CodexPane/CodexPane.test.ts`

Expected: FAIL because `cwd` and the flattened file renderer do not exist and the current output contains the nested group.

- [ ] **Step 3: Carry the pane cwd into renderer state**

Change the shared event and session shapes:

```ts
| { type: 'thread-ready'; threadId: string; cwd: string }

export interface CodexGuiSessionState {
  cwd: string;
  // existing fields remain unchanged
}
```

Initialize `cwd: ''` in `createCodexGuiSession()` and emit the manager-owned cwd when initialization completes:

```ts
emit(entry, { type: 'thread-ready', threadId, cwd: entry.cwd });
```

The reducer stores both `threadId` and `cwd` from that event.

- [ ] **Step 4: Implement the single inline file-change component**

Create `CodexFileChanges.tsx` with these public helpers:

```ts
export function relativeCodexPath(cwd: string, filePath: string): string;
export function fileChangeVerb(status: CodexGuiItemStatus, kind: string): string;
```

`relativeCodexPath` normalizes `/` to `\\`, compares Windows paths case-insensitively, and strips `cwd` only when the file is inside it. `fileChangeVerb` returns `Editing`, `Adding`, `Edited`, `Added`, `Deleted`, `Renamed`, `Failed`, `Declined`, or `Interrupted`.

Render one unframed conversation activity block. Each change has exactly one heading and its visible diff:

```tsx
<section data-codex-file-changes className="my-2 space-y-3 text-xs">
  <div className="flex items-baseline gap-2">
    <span className={statusClass(item.status)}>{fileChangeVerb(item.status, change.kind)}</span>
    <span title={change.path} className="break-all font-mono text-zinc-500">
      {relativeCodexPath(cwd, change.path)}
    </span>
  </div>
  {change.diff && <ColorizedDiff diff={change.diff} />}
</section>
```

Move `ColorizedDiff` and its line classifiers from `CodexActivityGroup.tsx` into this file. Keep `CodexActivityGroup` command-only. `CodexTimeline` renders `file-group` nodes through `CodexFileChanges` and passes `session.cwd`.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run: `npx vitest run src/renderer/stores/codex-gui.test.ts src/renderer/components/CodexPane/CodexPane.test.ts`

Expected: PASS with no nested file completion labels.

- [ ] **Step 6: Commit the inline rendering change**

```powershell
git add src/shared/codex-gui.ts src/main/codex-gui-manager.ts src/renderer/stores/codex-gui.ts src/renderer/components/CodexPane/CodexFileChanges.tsx src/renderer/components/CodexPane/CodexTimeline.tsx src/renderer/components/CodexPane/CodexActivityGroup.tsx src/renderer/components/CodexPane/CodexPane.test.ts src/renderer/stores/codex-gui.test.ts
git commit -m "fix(codex-gui): render file changes inline"
```

---

### Task 2: Make pane focus and viewport behavior deterministic

**Files:**
- Modify: `src/shared/codex-gui.ts`
- Modify: `src/renderer/stores/codex-gui.ts`
- Modify: `src/renderer/components/CodexPane/CodexPane.tsx`
- Test: `src/renderer/components/CodexPane/CodexPane.test.ts`
- Test: `src/renderer/stores/codex-gui.test.ts`

**Interfaces:**
- Produces: `shouldFocusCodexComposer`, `codexAutoScrollMode`, and `setViewport(paneId, scrollTop, followTail)`.

- [ ] **Step 1: Extend the failing focus tests with viewport-state tests**

Keep the two existing tests that currently fail because `shouldFocusCodexComposer` is missing. Add:

```ts
it('stores temporary pane viewport state without persisting conversation history', () => {
  useCodexGuiStore.setState({ sessions: {} });
  useCodexGuiStore.getState().ensureSession('pane-scroll');
  useCodexGuiStore.getState().setViewport('pane-scroll', 480, false);
  expect(useCodexGuiStore.getState().sessions['pane-scroll']).toMatchObject({ scrollTop: 480, followTail: false });
});
```

Add pure helper assertions for instant initial positioning, smooth live follow, and no movement after the user detaches from the tail.

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npx vitest run src/renderer/components/CodexPane/CodexPane.test.ts src/renderer/stores/codex-gui.test.ts`

Expected: FAIL because `shouldFocusCodexComposer` and `setViewport` are absent.

- [ ] **Step 3: Implement safe click-to-focus**

Export:

```ts
const CODEX_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [contenteditable], [role="button"], [role="option"], [role="combobox"], [data-codex-no-focus]';

export function shouldFocusCodexComposer(
  target: { closest(selector: string): unknown } | null,
  selectedText: string,
): boolean {
  return selectedText.length === 0 && !target?.closest(CODEX_INTERACTIVE_SELECTOR);
}
```

Attach a click handler to the pane root. It focuses `textareaRef` only when the helper returns true. Do not alter focus after clicks inside diffs, approval controls, selectors, links, or while transcript text is selected.

- [ ] **Step 4: Store and restore viewport state**

Add `scrollTop: number` and `followTail: boolean` to each ephemeral session. Add the store method:

```ts
setViewport(paneId, scrollTop, followTail) {
  set((state) => ({ sessions: {
    ...state.sessions,
    [paneId]: { ...(state.sessions[paneId] ?? createCodexGuiSession()), scrollTop, followTail },
  } }));
}
```

On scroll, use a 32-pixel tail threshold and call `setViewport`. An upward wheel immediately stores `followTail: false`. First mount restores `scrollTop` when detached, otherwise jumps to the bottom with `behavior: 'auto'`. Later live events use smooth scrolling only when `followTail` is true. Resize must not force a detached pane to the bottom.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run: `npx vitest run src/renderer/components/CodexPane/CodexPane.test.ts src/renderer/stores/codex-gui.test.ts`

Expected: PASS, including the two previously failing focus tests.

- [ ] **Step 6: Commit pane interaction fixes**

```powershell
git add src/shared/codex-gui.ts src/renderer/stores/codex-gui.ts src/renderer/components/CodexPane/CodexPane.tsx src/renderer/components/CodexPane/CodexPane.test.ts src/renderer/stores/codex-gui.test.ts
git commit -m "fix(codex-gui): stabilize pane focus and scrolling"
```

---

### Task 3: Replace the local queue with TUI-style turn steering

**Files:**
- Modify: `src/shared/codex-gui.ts`
- Modify: `src/main/codex-gui-manager.ts`
- Test: `src/main/codex-gui-manager.test.ts`
- Modify: `src/renderer/stores/codex-gui.ts`
- Modify: `src/renderer/components/CodexPane/CodexPane.tsx`
- Test: `src/renderer/components/CodexPane/CodexPane.test.ts`
- Test: `src/renderer/stores/codex-gui.test.ts`

**Interfaces:**
- Consumes: app-server `turn/start` and `turn/steer`.
- Produces: `markOptimisticUserMessageFailed(paneId, id)` and a failure-safe composer restore path.

- [ ] **Step 1: Replace queue tests with failing steer tests**

Delete tests asserting FIFO `messageQueue` behavior. Add a manager test that begins `turn-1`, sends a second message, and asserts:

```ts
expect(child.writes.map(JSON.parse)).toContainEqual(expect.objectContaining({
  method: 'turn/steer',
  params: {
    threadId: 'thread-1',
    expectedTurnId: 'turn-1',
    clientUserMessageId: 'client-2',
    input: [{ type: 'text', text: 'Focus on the pane bug', text_elements: [] }],
  },
}));
expect(child.writes.map(JSON.parse).filter((message) => message.method === 'turn/start')).toHaveLength(2);
```

The two `turn/start` calls are the ephemeral thread creation and the first user turn. Add cases for image inputs, two simultaneous submit calls, a mismatched turn error, and a completion arriving before the steer response.

- [ ] **Step 2: Run manager tests and verify RED**

Run: `npx vitest run src/main/codex-gui-manager.test.ts`

Expected: FAIL because active input is placed in `messageQueue` and no `turn/steer` request is written.

- [ ] **Step 3: Implement serialized start-or-steer submission**

Remove `QueuedMessage`, `messageQueue`, `drainMessageQueue`, `wasQueued`, and all `queued` item-state writes. Replace `startingTurn` with `submitting: boolean`.

Inside `sendMessage`, reject a second simultaneous submission with `A Codex GUI message is already being submitted`. Snapshot `peer`, `threadId`, and `activeTurnId`. Build input once. Use:

```ts
if (activeTurnId) {
  const result = await peer.request<{ turnId: string }>('turn/steer', {
    threadId,
    expectedTurnId: activeTurnId,
    clientUserMessageId: clientId,
    input,
  });
  if (entry.peer !== peer) return;
  if (result.turnId !== activeTurnId) throw new Error('Codex steered a different active turn');
} else {
  const result = await peer.request<{ turn: { id: string } }>('turn/start', {
    threadId, clientUserMessageId: clientId, input,
  });
  // retain the existing late turn/completed guard
}
```

Always clear `submitting` only when the captured peer is still current. Never call `turn/start` from the steer error path.

- [ ] **Step 4: Make optimistic submission failure recoverable**

Remove `queued?: boolean` from the shared user item. Add `markOptimisticUserMessageFailed`, which sets the matching optimistic user item to `status: 'failed'` without adding a timeline node.

In `handleSend`, retain the submitted text and attachments until the IPC promise succeeds. On rejection:

```ts
markOptimisticUserMessageFailed(paneId, clientMessageId);
setInput((current) => current ? `${trimmed}\n${current}` : trimmed);
setAttachments((current) => mergeCodexAttachments(sentAttachments, current));
```

Revoke no restored blob URLs. Change active-turn copy from `Queue a message…` / `Queue message` to `Guide the active turn…` / `Guide active turn`.

- [ ] **Step 5: Run all steering tests and verify GREEN**

Run: `npx vitest run src/main/codex-gui-manager.test.ts src/renderer/stores/codex-gui.test.ts src/renderer/components/CodexPane/CodexPane.test.ts`

Expected: PASS with no queue labels or local FIFO state.

- [ ] **Step 6: Commit turn steering**

```powershell
git add src/shared/codex-gui.ts src/main/codex-gui-manager.ts src/main/codex-gui-manager.test.ts src/renderer/stores/codex-gui.ts src/renderer/stores/codex-gui.test.ts src/renderer/components/CodexPane/CodexPane.tsx src/renderer/components/CodexPane/CodexPane.test.ts
git commit -m "feat(codex-gui): steer active turns like the TUI"
```

---

### Task 4: Ignore stale process generations and restart once safely

**Files:**
- Modify: `src/main/codex-gui-manager.ts`
- Test: `src/main/codex-gui-manager.test.ts`

**Interfaces:**
- Produces: generation-aware launch callbacks and one bounded automatic restart.

- [ ] **Step 1: Write failing lifecycle-race tests**

Use fake timers and two fake child processes. Cover:

```ts
it('ignores data and exit callbacks from the previous process generation after restart', async () => {
  // launch generation 1, restart into generation 2, then emit warning and exit on child 1
  // assert generation 2 remains connected and receives neither stale warning nor disconnect
});

it('automatically restarts once after an unexpected exit', async () => {
  vi.useFakeTimers();
  // exit child 1, advance 500 ms, assert child 2 was spawned
  // exit child 2 before stability and assert no child 3 is spawned
});
```

Also assert `kill` marks the entry closed before the child exit callback and never restarts it.

- [ ] **Step 2: Run the manager test and verify RED**

Run: `npx vitest run src/main/codex-gui-manager.test.ts`

Expected: FAIL because entries have no generation or automatic restart guard.

- [ ] **Step 3: Add generation-aware lifecycle state**

Add to `PaneEntry`:

```ts
generation: number;
restartUsed: boolean;
restartTimer: ReturnType<typeof setTimeout> | null;
stabilityTimer: ReturnType<typeof setTimeout> | null;
```

Increment `generation` before every launch and capture it with `proc` and `peer`. Every stdout, stderr, error, exit, initialization continuation, and request continuation first verifies the entry is not closed and both captured generation and process/peer still match.

`stopChild` clears timers, rejects the old peer, nulls the stored process before calling `kill`, and does not reset `stopping` until the caller decides the next state.

- [ ] **Step 4: Implement one bounded recovery attempt**

On unexpected error or exit, mark the pane `restarting`, clear active work and pending approvals, then schedule `launch(entry)` after 500 ms if the generation still matches. Set `restartUsed = true`. After the replacement process stays ready for 30 seconds, reset `restartUsed = false`.

If the replacement exits before stability, leave the pane `disconnected` and expose manual restart. Emit the notice `Codex restarted with a new empty conversation after an unexpected exit.` only after the replacement ephemeral thread becomes ready.

- [ ] **Step 5: Run manager tests and verify GREEN**

Run: `npx vitest run src/main/codex-gui-manager.test.ts`

Expected: PASS with fake timers restored after each test.

- [ ] **Step 6: Commit lifecycle hardening**

```powershell
git add src/main/codex-gui-manager.ts src/main/codex-gui-manager.test.ts
git commit -m "fix(codex-gui): guard app-server process generations"
```

---

### Task 5: Make window handoff ordered and bound protocol memory

**Files:**
- Modify: `src/shared/codex-gui.ts`
- Modify: `src/main/codex-gui-manager.ts`
- Test: `src/main/codex-gui-manager.test.ts`
- Modify: `src/main/codex-gui/json-rpc.ts`
- Test: `src/main/codex-gui/json-rpc.test.ts`
- Modify: `src/main/preload.ts`
- Modify: `src/renderer/stores/codex-gui.ts`
- Test: `src/renderer/stores/codex-gui.test.ts`

**Interfaces:**
- Produces: sequenced `CodexGuiEvent` delivery and bounded transport/state buffers.

- [ ] **Step 1: Write failing sequence and boundary tests**

Add a store test where live sequence 6 is reduced before hydration through sequence 5; hydration must be ignored. Add another where hydration through sequence 6 is followed by duplicate sequence 6; the duplicate must be ignored.

Add manager tests proving reassignment stops delivery to the old window and an attach racing with an event leaves the new window with exactly one copy.

Add JSONL tests for a frame larger than 16 MiB, a partial frame growing past the limit, and recovery on the next valid line.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npx vitest run src/main/codex-gui/json-rpc.test.ts src/main/codex-gui-manager.test.ts src/renderer/stores/codex-gui.test.ts`

Expected: FAIL because delivery has no sequence and the parser has no explicit maximum frame.

- [ ] **Step 3: Add event sequencing and compact hydration**

Add `sequence: number` to normalized live events and `throughSequence: number` to `hydrate`. Store `lastSequence` in `CodexGuiSessionState`. The reducer ignores live events at or below `lastSequence` and ignores hydration whose `throughSequence` is older than current state.

Replace `eventLog` with a compact snapshot accumulator:

- latest connection, thread, title, and active-turn events;
- one latest `item-upsert` per item id;
- unresolved request cards plus resolved state needed for visible transcript order;
- at most 20 warning/diagnostic events.

Attach sends one hydrate event built from the accumulator and records the current sequence. Future live events increment the sequence. Reassign ownership before hydration so the old window receives nothing after the transfer.

- [ ] **Step 4: Add explicit protocol limits**

In `json-rpc.ts`, define and export:

```ts
export const MAX_CODEX_JSONL_FRAME_BYTES = 16 * 1024 * 1024;
```

Track buffered UTF-8 bytes, emit one protocol error when the limit is exceeded, discard through the next newline, and resume parsing subsequent frames. Cap manager stderr at 20,000 characters and command output retained per item at 2 MiB, keeping the newest output and prefixing `[earlier output truncated]\n` once.

Coalesce high-frequency delta notifications by method, turn id, and item id and flush them at most once every 32 ms or before a non-delta event.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run: `npx vitest run src/main/codex-gui/json-rpc.test.ts src/main/codex-gui-manager.test.ts src/renderer/stores/codex-gui.test.ts`

Expected: PASS with deterministic window ownership and bounded buffers.

- [ ] **Step 6: Commit ordered handoff and bounds**

```powershell
git add src/shared/codex-gui.ts src/main/codex-gui-manager.ts src/main/codex-gui-manager.test.ts src/main/codex-gui/json-rpc.ts src/main/codex-gui/json-rpc.test.ts src/main/preload.ts src/renderer/stores/codex-gui.ts src/renderer/stores/codex-gui.test.ts
git commit -m "fix(codex-gui): order pane handoff and bound protocol state"
```

---

### Task 6: Verify the core reliability slice

**Files:**
- Modify only a file from Tasks 1–5 when a failing check identifies a specific defect.

**Interfaces:**
- Produces: evidence that the core reliability slice works without regressing other panes.

- [ ] **Step 1: Run all Codex GUI tests**

Run: `npx vitest run src/main/codex-gui src/main/codex-gui-manager.test.ts src/main/codex-gui-image.test.ts src/renderer/stores/codex-gui.test.ts src/renderer/components/CodexPane/CodexPane.test.ts src/renderer/stores/terminals-codex-gui.test.ts`

Expected: PASS.

- [ ] **Step 2: Run the complete test suite**

Run: `npm test`

Expected: every test passes.

- [ ] **Step 3: Run the production build**

Run: `npm run build`

Expected: main, renderer, and speech helper builds pass.

- [ ] **Step 4: Perform focused manual verification**

Open a Codex GUI pane and verify:

1. A file edit appears once as `Edited <relative path>` with its diff directly below.
2. Sending guidance while a command runs steers the same turn and creates no queued badge or second turn.
3. Scrolling upward holds position while output continues; returning to the bottom resumes following.
4. Blank pane clicks focus the composer, while selecting diff text does not.
5. Resizing and moving the pane between windows preserves the transcript without duplicates.
6. Ending app-server unexpectedly performs one fresh-conversation recovery attempt.

- [ ] **Step 5: Check the final diff**

Run: `git diff --check` and `git status --short`.

Expected: no whitespace errors and no unrelated files staged by these tasks.

## Follow-up Plan Boundary

Dynamic model, effort, permission, Chat/Plan, review controls, and the remaining
app-server item/request parity form a separately testable second subproject.
Create `docs/superpowers/plans/2026-09-06-codex-gui-controls-protocol-parity.md`
after this core reliability slice is green. This separation keeps pane and
transport regressions independently reviewable from new toolbar features.
