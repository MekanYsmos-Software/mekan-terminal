import { describe, expect, it } from 'vitest';
import { buildServerResponse, mapNotification, mapServerRequest } from './protocol';

describe('Codex GUI protocol adapter', () => {
  it('maps generated thread names for the pane header', () => {
    expect(mapNotification('thread/name/updated', {
      threadId: 'thread-1',
      threadName: 'Inspect image attachments',
    })).toEqual([{
      type: 'thread-name-updated',
      threadId: 'thread-1',
      title: 'Inspect image attachments',
    }]);
  });

  it('normalizes local images from user messages', () => {
    expect(mapNotification('item/completed', {
      turnId: 'turn-1',
      item: {
        type: 'userMessage', id: 'user-1', clientId: 'client-1',
        content: [
          { type: 'text', text: 'Inspect this', text_elements: [] },
          { type: 'localImage', path: 'C:\\Project\\shot.png' },
        ],
      },
    })).toEqual([{ type: 'item-upsert', item: {
      id: 'client-1', turnId: 'turn-1', kind: 'user', status: 'completed',
      text: 'Inspect this',
      images: [{ path: 'C:\\Project\\shot.png', name: 'shot.png' }],
    } }]);
  });

  it('normalizes completed commands with output and timing', () => {
    const events = mapNotification('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1', completedAtMs: 10,
      item: {
        type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: 'C:\\Project',
        status: 'completed', aggregatedOutput: '12 tests passed', exitCode: 0,
        durationMs: 1200, commandActions: [], processId: null, source: 'agent',
        pluginId: null, scriptPath: null,
      },
    });

    expect(events).toEqual([{ type: 'item-upsert', item: expect.objectContaining({
      id: 'cmd-1', kind: 'command', status: 'completed', output: '12 tests passed', exitCode: 0,
    }) }]);
  });

  it('preserves web search queries and actions for the activity timeline', () => {
    expect(mapNotification('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      item: {
        type: 'webSearch',
        id: 'search-1',
        query: 'Codex app server protocol',
        action: {
          type: 'search',
          query: 'Codex app server protocol',
          queries: ['Codex app server protocol'],
        },
      },
    })).toEqual([{ type: 'item-upsert', item: {
      id: 'search-1',
      turnId: 'turn-1',
      kind: 'tool',
      status: 'completed',
      label: 'Web search · Codex app server protocol',
      details: {
        query: 'Codex app server protocol',
        action: {
          type: 'search',
          query: 'Codex app server protocol',
          queries: ['Codex app server protocol'],
        },
      },
    } }]);
  });

  it('maps streamed assistant and command deltas', () => {
    expect(mapNotification('item/agentMessage/delta', {
      threadId: 'thread-1', turnId: 'turn-1', itemId: 'msg-1', delta: 'Hello',
    })).toEqual([{ type: 'agent-text-delta', turnId: 'turn-1', itemId: 'msg-1', delta: 'Hello' }]);
    expect(mapNotification('item/commandExecution/outputDelta', {
      threadId: 'thread-1', turnId: 'turn-1', itemId: 'cmd-1', delta: 'PASS\n',
    })).toEqual([{ type: 'command-output-delta', itemId: 'cmd-1', delta: 'PASS\n' }]);
  });

  it('turns command approval requests into safe renderer data', () => {
    expect(mapServerRequest(7, 'item/commandExecution/requestApproval', {
      itemId: 'cmd-1', command: 'npm publish', cwd: 'C:\\Project', reason: 'Writes externally',
    })).toEqual({ type: 'request-opened', request: {
      kind: 'command-approval', requestId: '7', itemId: 'cmd-1',
      command: 'npm publish', cwd: 'C:\\Project', reason: 'Writes externally',
    } });
  });

  it('maps questions and MCP form elicitation', () => {
    expect(mapServerRequest('q1', 'item/tool/requestUserInput', {
      itemId: 'tool-1', questions: [{
        id: 'choice', header: 'Mode', question: 'Choose mode', isOther: false,
        isSecret: false, options: [{ label: 'Safe', description: 'Use safe mode' }],
      }],
    })).toMatchObject({ request: { kind: 'user-input', questions: [{ id: 'choice', options: [{ label: 'Safe' }] }] } });
    expect(mapServerRequest('m1', 'mcpServer/elicitation/request', {
      serverName: 'example', message: 'Enter value', mode: 'form', requestedSchema: { type: 'object' },
    })).toMatchObject({ request: { kind: 'mcp-elicitation', mode: 'form', schema: { type: 'object' } } });
  });

  it('maps permission decline to an empty granted profile', () => {
    expect(buildServerResponse('item/permissions/requestApproval', {
      permissions: { network: { enabled: true }, fileSystem: null },
    }, { kind: 'permission-approval', requestId: 'p1', decision: 'decline' })).toEqual({
      permissions: {}, scope: 'turn',
    });
  });

  it('maps user answers to app-server answer objects', () => {
    expect(buildServerResponse('item/tool/requestUserInput', {}, {
      kind: 'user-input', requestId: 'q1', answers: { choice: ['Safe'] },
    })).toEqual({ answers: { choice: { answers: ['Safe'] } } });
  });

  it('rejects a response kind that does not match the pending request', () => {
    expect(() => buildServerResponse('item/fileChange/requestApproval', {}, {
      kind: 'command-approval', requestId: '1', decision: 'accept',
    })).toThrow('does not match');
  });

  it('ignores unknown notifications without exposing raw payloads', () => {
    expect(mapNotification('account/updated', { token: 'secret' })).toEqual([]);
  });
});
