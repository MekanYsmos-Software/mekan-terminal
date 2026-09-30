import { describe, expect, it, vi } from 'vitest';
import type { CodexGuiItem } from '@shared/codex-gui';
import { createCodexGuiSession, groupCodexTimeline, reduceCodexGuiEvent, sameCodexActivityNode, useCodexGuiStore } from './codex-gui';

const command = (
  id: string,
  status: 'in-progress' | 'completed' | 'failed' = 'completed',
): Extract<CodexGuiItem, { kind: 'command' }> => ({
  id,
  turnId: 'turn-1',
  kind: 'command',
  status,
  command: `echo ${id}`,
  cwd: 'C:\\Project',
  output: '',
  exitCode: status === 'failed' ? 1 : 0,
  durationMs: 10,
});

describe('Codex GUI reducer', () => {
  it('hydrates replayed history atomically', () => {
    const state = reduceCodexGuiEvent(createCodexGuiSession(), {
      type: 'hydrate',
      events: [
        { type: 'thread-ready', threadId: 'thread-restored' },
        { type: 'connection', state: 'ready' },
        { type: 'warning', message: 'Restored notice' },
      ],
    } as never);

    expect(state).toMatchObject({
      threadId: 'thread-restored',
      connection: 'ready',
      notice: 'Restored notice',
    });
  });

  it('stores the generated thread name for the pane header', () => {
    const state = reduceCodexGuiEvent(createCodexGuiSession(), {
      type: 'thread-name-updated',
      threadId: 'thread-1',
      title: 'Inspect image attachments',
    });

    expect(state.title).toBe('Inspect image attachments');
  });

  it('keeps app-server warnings separate from fatal connection errors', () => {
    const state = reduceCodexGuiEvent(createCodexGuiSession(), {
      type: 'warning',
      message: 'A tool is still connecting',
    });

    expect(state.error).toBeNull();
    expect(state.notice).toBe('A tool is still connecting');
  });

  it('stores dynamic controls and the active bypass permission profile', () => {
    const state = reduceCodexGuiEvent(createCodexGuiSession(), {
      type: 'controls-updated',
      controls: {
        model: 'gpt-5.6-sol', effort: 'high', permission: ':danger-full-access',
        approvalPolicy: 'never', sandbox: 'dangerFullAccess', collaborationMode: 'default',
        personality: null, serviceTier: null,
        models: [{
          id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol',
          description: 'Flagship coding model', supportedReasoningEfforts: [
            { reasoningEffort: 'high', description: 'Deeper' },
          ], defaultReasoningEffort: 'high', supportsPersonality: false,
          serviceTiers: [], defaultServiceTier: null, isDefault: true,
        }],
        permissions: [{ id: ':danger-full-access', description: null, allowed: true }],
        collaborationModes: [{ name: 'Default', mode: 'default', model: null, reasoningEffort: null }],
      },
    } as never);

    expect((state as unknown as { controls: unknown }).controls).toMatchObject({
      model: 'gpt-5.6-sol', effort: 'high', permission: ':danger-full-access',
    });
  });

  it('keeps optimistic image attachments with the user message', () => {
    useCodexGuiStore.setState({ sessions: {} });
    useCodexGuiStore.getState().ensureSession('pane-1');
    useCodexGuiStore.getState().addOptimisticUserMessage(
      'pane-1',
      'client-1',
      '',
      [{
        path: 'C:\\Project\\shot.png',
        name: 'shot.png',
        previewUrl: 'data:image/png;base64,c2hvdA==',
      }],
    );
    expect(useCodexGuiStore.getState().sessions['pane-1'].items['client-1']).toMatchObject({
      kind: 'user',
      text: '',
      images: [{
        path: 'C:\\Project\\shot.png',
        name: 'shot.png',
        previewUrl: 'data:image/png;base64,c2hvdA==',
      }],
    });
  });

  it('preserves image previews when the server confirms an optimistic message', () => {
    useCodexGuiStore.setState({ sessions: {} });
    useCodexGuiStore.getState().ensureSession('pane-preview');
    useCodexGuiStore.getState().addOptimisticUserMessage(
      'pane-preview',
      'client-preview',
      'What is shown?',
      [{
        path: 'C:\\Project\\screen.png',
        name: 'screen.png',
        previewUrl: 'data:image/png;base64,c2NyZWVu',
      }],
    );

    useCodexGuiStore.getState().handleEvent('pane-preview', {
      type: 'item-upsert',
      item: {
        id: 'client-preview',
        turnId: 'turn-1',
        kind: 'user',
        status: 'completed',
        text: 'What is shown?',
        images: [{ path: 'C:\\Project\\screen.png', name: 'screen.png' }],
      },
    });

    expect(useCodexGuiStore.getState().sessions['pane-preview'].items['client-preview']).toMatchObject({
      turnId: 'turn-1',
      images: [{ previewUrl: 'data:image/png;base64,c2NyZWVu' }],
    });
  });

  it('marks a rejected optimistic message as not sent without duplicating it', () => {
    useCodexGuiStore.setState({ sessions: {} });
    useCodexGuiStore.getState().ensureSession('pane-failed');
    useCodexGuiStore.getState().addOptimisticUserMessage(
      'pane-failed',
      'client-failed',
      'Guide the active turn',
    );

    useCodexGuiStore.getState().markOptimisticUserMessageFailed('pane-failed', 'client-failed');

    const session = useCodexGuiStore.getState().sessions['pane-failed'];
    expect(session.items['client-failed']).toMatchObject({
      id: 'client-failed',
      kind: 'user',
      status: 'failed',
    });
    expect(session.timelineOrder).toEqual([{ kind: 'item', id: 'client-failed' }]);
  });

  it('releases retained blob previews when a pane session is removed', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    useCodexGuiStore.setState({ sessions: {} });
    useCodexGuiStore.getState().ensureSession('pane-blob');
    useCodexGuiStore.getState().addOptimisticUserMessage(
      'pane-blob',
      'client-blob',
      '',
      [{ path: 'C:\\Project\\photo.png', name: 'photo.png', previewUrl: 'blob:photo-preview' }],
    );

    useCodexGuiStore.getState().removeSession('pane-blob');

    expect(revoke).toHaveBeenCalledWith('blob:photo-preview');
    revoke.mockRestore();
  });

  it('releases stale blob previews before hydrating restored history', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    useCodexGuiStore.setState({ sessions: {} });
    useCodexGuiStore.getState().ensureSession('pane-hydrate');
    useCodexGuiStore.getState().addOptimisticUserMessage(
      'pane-hydrate',
      'client-hydrate',
      '',
      [{ path: 'C:\\Project\\photo.png', name: 'photo.png', previewUrl: 'blob:hydrate-preview' }],
    );

    useCodexGuiStore.getState().handleEvent('pane-hydrate', { type: 'hydrate', events: [] });

    expect(revoke).toHaveBeenCalledWith('blob:hydrate-preview');
    revoke.mockRestore();
  });

  it('accumulates deltas then trusts the completed item', () => {
    let state = createCodexGuiSession();
    state = reduceCodexGuiEvent(state, {
      type: 'agent-text-delta', turnId: 'turn-1', itemId: 'msg-1', delta: 'Hel',
    });
    state = reduceCodexGuiEvent(state, {
      type: 'agent-text-delta', turnId: 'turn-1', itemId: 'msg-1', delta: 'lo',
    });
    expect(state.items['msg-1']).toMatchObject({ text: 'Hello', status: 'in-progress' });

    state = reduceCodexGuiEvent(state, { type: 'item-upsert', item: {
      id: 'msg-1', turnId: 'turn-1', kind: 'assistant', status: 'completed', text: 'Hello!', phase: null,
    } });
    expect(state.items['msg-1']).toMatchObject({ text: 'Hello!', status: 'completed' });
    expect(state.timelineOrder).toEqual([{ kind: 'item', id: 'msg-1' }]);
  });

  it('keeps resolved requests in the transcript as read-only cards', () => {
    let state = createCodexGuiSession();
    state = reduceCodexGuiEvent(state, { type: 'request-opened', request: {
      kind: 'command-approval', requestId: '7', itemId: 'cmd',
      command: 'npm publish', cwd: null, reason: null,
    } });
    state = reduceCodexGuiEvent(state, { type: 'request-resolved', requestId: '7' });
    expect(state.requests['7'].resolved).toBe(true);
    expect(state.timelineOrder).toEqual([{ kind: 'request', id: '7' }]);
  });

  it('clears only the matching active turn and records disconnect errors', () => {
    let state = reduceCodexGuiEvent(createCodexGuiSession(), { type: 'turn-started', turnId: 'turn-1' });
    state = reduceCodexGuiEvent(state, {
      type: 'turn-completed', turnId: 'another-turn', status: 'completed', error: null,
    });
    expect(state.activeTurnId).toBe('turn-1');

    state = reduceCodexGuiEvent(state, {
      type: 'connection', state: 'disconnected', message: 'Server exited',
    });
    expect(state).toMatchObject({ connection: 'disconnected', error: 'Server exited' });
  });
});

describe('Codex GUI reducer memoization contract', () => {
  it('keeps the reference of items a delta does not touch', () => {
    let state = reduceCodexGuiEvent(createCodexGuiSession(), {
      type: 'item-upsert',
      item: { id: 'a', turnId: 'turn-1', kind: 'assistant', status: 'completed', text: 'Done', phase: null },
    });
    const before = state.items['a'];

    state = reduceCodexGuiEvent(state, {
      type: 'agent-text-delta', turnId: 'turn-1', itemId: 'b', delta: 'streaming',
    });

    // React.memo skips rows whose item prop is reference-equal, so an untouched
    // item must never be re-created by a delta aimed at another item.
    expect(state.items['a']).toBe(before);
  });
});

describe('Codex GUI activity node memoization', () => {
  const activity = (item: CodexGuiItem) => {
    const [node] = groupCodexTimeline([{ kind: 'item', item }]);
    if (node.kind !== 'command-group' && node.kind !== 'file-group') {
      throw new Error('expected an activity group');
    }
    return node;
  };

  it('reports no change when every grouped item reference is identical', () => {
    const item = command('1');
    expect(sameCodexActivityNode(activity(item), activity(item))).toBe(true);
  });

  it('reports a change when a grouped item was replaced', () => {
    expect(sameCodexActivityNode(activity(command('1')), activity(command('1')))).toBe(false);
  });

  it('reports a change when the group gained or lost an item', () => {
    const shared = command('1');
    const [one] = groupCodexTimeline([{ kind: 'item', item: shared }]);
    const [two] = groupCodexTimeline([
      { kind: 'item', item: shared },
      { kind: 'item', item: command('2') },
    ]);
    if ((one.kind !== 'command-group' && one.kind !== 'file-group')
      || (two.kind !== 'command-group' && two.kind !== 'file-group')) {
      throw new Error('expected activity groups');
    }
    expect(sameCodexActivityNode(one, two)).toBe(false);
  });
});

describe('Codex GUI timeline grouping', () => {
  it('groups only adjacent commands from the same turn', () => {
    const items: CodexGuiItem[] = [command('1'), command('2'), {
      id: 'msg', turnId: 'turn-1', kind: 'assistant', status: 'completed', text: 'Done', phase: null,
    }, command('3')];
    const grouped = groupCodexTimeline(items.map((item) => ({ kind: 'item' as const, item })));
    expect(grouped.map((node) => node.kind)).toEqual(['command-group', 'item', 'command-group']);
    expect(grouped[0]).toMatchObject({ label: 'Ran 2 commands' });
  });

  it('shows failures in a collapsed command group', () => {
    const grouped = groupCodexTimeline([
      { kind: 'item', item: command('1') },
      { kind: 'item', item: command('2', 'failed') },
    ]);
    expect(grouped[0]).toMatchObject({ label: 'Ran 2 commands', failed: true });
  });

  it('counts changed files and keeps turns separate', () => {
    const first: CodexGuiItem = {
      id: 'files-1', turnId: 'turn-1', kind: 'file-change', status: 'completed',
      changes: [{ path: 'one.ts', kind: 'update', diff: '+one' }, { path: 'two.ts', kind: 'create', diff: '+two' }],
    };
    const second: CodexGuiItem = {
      id: 'files-2', turnId: 'turn-2', kind: 'file-change', status: 'in-progress',
      changes: [{ path: 'three.ts', kind: 'update', diff: '+three' }],
    };
    const grouped = groupCodexTimeline([
      { kind: 'item', item: first },
      { kind: 'item', item: second },
    ]);
    expect(grouped).toMatchObject([
      { kind: 'file-group', label: 'Changed 2 files' },
      { kind: 'file-group', label: 'Changing file' },
    ]);
  });
});
