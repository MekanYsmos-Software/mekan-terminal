import { describe, expect, it } from 'vitest';
import type { CodexGuiItem } from '@shared/codex-gui';
import { createCodexGuiSession, groupCodexTimeline, reduceCodexGuiEvent } from './codex-gui';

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
