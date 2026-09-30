import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createCodexGuiManager, resolveCodexAppServerCommand } from './codex-gui-manager';

function fakeProcess() {
  const stdout = new EventEmitter() as EventEmitter & { setEncoding(value: string): void };
  stdout.setEncoding = vi.fn();
  const stderr = new EventEmitter() as EventEmitter & { setEncoding(value: string): void };
  stderr.setEncoding = vi.fn();
  const writes: string[] = [];
  const process = new EventEmitter() as EventEmitter & {
    stdout: typeof stdout;
    stderr: typeof stderr;
    stdin: { write(value: string): void };
    kill(): void;
  };
  process.stdout = stdout;
  process.stderr = stderr;
  process.stdin = { write: (value) => writes.push(value) };
  process.kill = vi.fn();
  return { process, writes };
}

function fakeWindow(id = 4) {
  return {
    id,
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

async function initialize(child: ReturnType<typeof fakeProcess>) {
  const init = child.writes.map(JSON.parse).find((message) => message.method === 'initialize');
  child.process.stdout.emit('data', `${JSON.stringify({ id: init.id, result: {} })}\n`);
  await flush();
  const start = child.writes.map(JSON.parse).find((message) => message.method === 'thread/start');
  child.process.stdout.emit('data', `${JSON.stringify({
    id: start.id,
    result: {
      thread: { id: 'thread-1' },
      model: 'gpt-5.6-sol',
      modelProvider: 'openai',
      serviceTier: null,
      approvalPolicy: 'on-request',
      sandbox: {
        type: 'workspaceWrite', writableRoots: [], networkAccess: false,
        excludeTmpdirEnvVar: false, excludeSlashTmp: false,
      },
      activePermissionProfile: { id: ':workspace', extends: null },
      reasoningEffort: 'high',
    },
  })}\n`);
  await flush();

  const requests = child.writes.map(JSON.parse);
  const models = requests.find((message) => message.method === 'model/list');
  const permissions = requests.find((message) => message.method === 'permissionProfile/list');
  const modes = requests.find((message) => message.method === 'collaborationMode/list');
  if (models) {
    child.process.stdout.emit('data', `${JSON.stringify({
      id: models.id,
      result: {
        data: [{
          id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol',
          description: 'Flagship coding model', hidden: false,
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'Faster' },
            { reasoningEffort: 'high', description: 'Deeper' },
          ],
          defaultReasoningEffort: 'low', inputModalities: ['text', 'image'],
          supportsPersonality: false, serviceTiers: [
            { id: 'priority', name: 'Fast', description: 'Faster responses' },
          ],
          defaultServiceTier: null, isDefault: true,
        }],
        nextCursor: null,
      },
    })}\n`);
  }
  if (permissions) {
    child.process.stdout.emit('data', `${JSON.stringify({
      id: permissions.id,
      result: {
        data: [
          { id: ':read-only', description: null, allowed: true },
          { id: ':workspace', description: null, allowed: true },
          { id: ':danger-full-access', description: null, allowed: true },
        ],
        nextCursor: null,
      },
    })}\n`);
  }
  if (modes) {
    child.process.stdout.emit('data', `${JSON.stringify({
      id: modes.id,
      result: { data: [
        { name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' },
        { name: 'Default', mode: 'default', model: null, reasoning_effort: null },
      ] },
    })}\n`);
  }
  await flush();
  return start;
}

function setup() {
  const children: ReturnType<typeof fakeProcess>[] = [];
  const manager = createCodexGuiManager({
    findCodex: () => 'C:\\Tools\\codex.cmd',
    spawnProcess: () => {
      const child = fakeProcess();
      children.push(child);
      return child.process;
    },
    clientVersion: () => '0.1.29',
    platform: 'win32',
    comspec: 'cmd.exe',
  });
  return { manager, children };
}

describe('Codex GUI manager', () => {
  it('performs initialize then starts an ephemeral thread', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];

    expect(JSON.parse(child.writes[0])).toMatchObject({ method: 'initialize' });
    const start = await initialize(child);

    expect(child.writes.map(JSON.parse)).toContainEqual({ method: 'initialized', params: {} });
    expect(start.params).toMatchObject({ cwd: 'C:\\Project', ephemeral: true, serviceName: 'mekan_terminal' });
    expect(manager.getState(paneId)).toMatchObject({ threadId: 'thread-1', lifecycle: 'ready' });
  });

  it('discovers controls from app-server and publishes the active settings', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    const child = children[0];

    await initialize(child);

    const requests = child.writes.map(JSON.parse);
    expect(requests).toContainEqual(expect.objectContaining({
      method: 'model/list', params: { limit: 100, includeHidden: false },
    }));
    expect(requests).toContainEqual(expect.objectContaining({
      method: 'permissionProfile/list', params: { cwd: 'C:\\Project', limit: 100 },
    }));
    expect(requests).toContainEqual(expect.objectContaining({
      method: 'collaborationMode/list', params: {},
    }));
    expect(win.webContents.send.mock.calls.map((call) => call[1])).toContainEqual({
      type: 'controls-updated',
      controls: expect.objectContaining({
        model: 'gpt-5.6-sol',
        effort: 'high',
        permission: ':workspace',
        models: [expect.objectContaining({ model: 'gpt-5.6-sol' })],
        permissions: expect.arrayContaining([
          { id: ':danger-full-access', description: null, allowed: true },
        ]),
        collaborationModes: expect.arrayContaining([
          expect.objectContaining({ mode: 'plan', name: 'Plan' }),
        ]),
      }),
    });
  });

  it('updates model, reasoning, mode, and bypass permissions for later turns', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    const child = children[0];
    await initialize(child);
    const configurable = manager as unknown as {
      updateSettings?: (id: string, patch: Record<string, unknown>) => Promise<void>;
    };

    expect(configurable.updateSettings).toBeTypeOf('function');
    if (!configurable.updateSettings) return;
    const updating = configurable.updateSettings(paneId, {
      model: 'gpt-5.6-sol',
      permission: ':danger-full-access',
      collaborationMode: 'plan',
      serviceTier: 'priority',
    });
    const update = child.writes.map(JSON.parse).find((message) => message.method === 'thread/settings/update');
    expect(update.params).toEqual({
      threadId: 'thread-1',
      model: 'gpt-5.6-sol',
      permissions: ':danger-full-access',
      approvalPolicy: 'never',
      serviceTier: 'priority',
      collaborationMode: {
        mode: 'plan',
        settings: { model: 'gpt-5.6-sol', reasoning_effort: 'medium', developer_instructions: null },
      },
    });
    child.process.stdout.emit('data', `${JSON.stringify({ id: update.id, result: {} })}\n`);
    await updating;

    expect(win.webContents.send.mock.calls.map((call) => call[1])).toContainEqual({
      type: 'controls-updated',
      controls: expect.objectContaining({
        effort: 'medium', permission: ':danger-full-access', collaborationMode: 'plan', serviceTier: 'priority',
      }),
    });

    const updatingEffort = configurable.updateSettings(paneId, { effort: 'low' });
    const effortUpdate = child.writes.map(JSON.parse)
      .filter((message) => message.method === 'thread/settings/update').at(-1);
    expect(effortUpdate.params).toEqual({ threadId: 'thread-1', effort: 'low' });
    child.process.stdout.emit('data', `${JSON.stringify({ id: effortUpdate.id, result: {} })}\n`);
    await updatingEffort;
  });

  it('restores the previous approval policy when leaving bypass permissions', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const bypassing = manager.updateSettings(paneId, { permission: ':danger-full-access' });
    const bypassUpdate = child.writes.map(JSON.parse)
      .filter((message) => message.method === 'thread/settings/update').at(-1);
    expect(bypassUpdate.params).toEqual({
      threadId: 'thread-1', permissions: ':danger-full-access', approvalPolicy: 'never',
    });
    child.process.stdout.emit('data', `${JSON.stringify({ id: bypassUpdate.id, result: {} })}\n`);
    await bypassing;

    const restoring = manager.updateSettings(paneId, { permission: ':workspace' });
    const restoreUpdate = child.writes.map(JSON.parse)
      .filter((message) => message.method === 'thread/settings/update').at(-1);
    expect(restoreUpdate.params).toEqual({
      threadId: 'thread-1', permissions: ':workspace', approvalPolicy: 'on-request',
    });
    child.process.stdout.emit('data', `${JSON.stringify({ id: restoreUpdate.id, result: {} })}\n`);
    await restoring;
  });

  it('uses authoritative thread settings notifications for control state', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    const child = children[0];
    await initialize(child);

    child.process.stdout.emit('data', `${JSON.stringify({
      method: 'thread/settings/updated',
      params: {
        threadId: 'thread-1',
        threadSettings: {
          cwd: 'C:\\Project', approvalPolicy: 'never', approvalsReviewer: 'user',
          sandboxPolicy: { type: 'dangerFullAccess' },
          activePermissionProfile: { id: ':danger-full-access', extends: null },
          model: 'gpt-5.6-sol', modelProvider: 'openai', serviceTier: 'priority', effort: null,
          summary: null,
          collaborationMode: {
            mode: 'default',
            settings: { model: 'gpt-5.6-sol', reasoning_effort: null, developer_instructions: null },
          },
          multiAgentMode: 'explicitRequestOnly', personality: null,
        },
      },
    })}\n`);
    await flush();

    expect(manager.getStatus(paneId)).toMatchObject({
      model: 'gpt-5.6-sol', effort: null, permission: ':danger-full-access',
      collaborationMode: 'default', serviceTier: 'priority',
    });
    expect(win.webContents.send.mock.calls.map((call) => call[1])).toContainEqual({
      type: 'controls-updated',
      controls: expect.objectContaining({
        approvalPolicy: 'never', sandbox: 'dangerFullAccess', effort: null,
        permission: ':danger-full-access', collaborationMode: 'default',
      }),
    });
  });

  it('runs compact and uncommitted-review actions through app-server', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);
    const actionable = manager as unknown as {
      runAction?: (id: string, action: string) => Promise<void>;
    };

    expect(actionable.runAction).toBeTypeOf('function');
    if (!actionable.runAction) return;
    const compacting = actionable.runAction(paneId, 'compact');
    const compact = child.writes.map(JSON.parse).find((message) => message.method === 'thread/compact/start');
    expect(compact.params).toEqual({ threadId: 'thread-1' });
    child.process.stdout.emit('data', `${JSON.stringify({ id: compact.id, result: {} })}\n`);
    await compacting;

    const reviewing = actionable.runAction(paneId, 'review');
    const review = child.writes.map(JSON.parse).find((message) => message.method === 'review/start');
    expect(review.params).toEqual({
      threadId: 'thread-1', target: { type: 'uncommittedChanges' }, delivery: 'inline',
    });
    child.process.stdout.emit('data', `${JSON.stringify({
      id: review.id, result: { turn: { id: 'review-turn' }, reviewThreadId: 'thread-1' },
    })}\n`);
    await reviewing;
  });

  it('rejects unknown actions without starting a review', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);
    const actionable = manager as unknown as {
      runAction: (id: string, action: string) => Promise<void>;
    };

    const action = actionable.runAction(paneId, 'delete-everything');
    const accidentalReview = child.writes.map(JSON.parse).find((message) => message.method === 'review/start');
    if (accidentalReview) {
      child.process.stdout.emit('data', `${JSON.stringify({
        id: accidentalReview.id,
        result: { turn: { id: 'unexpected-review' }, reviewThreadId: 'thread-1' },
      })}\n`);
    }

    await expect(action).rejects.toThrow('Unknown Codex action');
    expect(child.writes.map(JSON.parse).some((message) => message.method === 'review/start')).toBe(false);
  });

  it('sends messages, interrupts turns, and completes approvals', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    const child = children[0];
    await initialize(child);

    const sending = manager.sendMessage(paneId, 'Fix tests', 'client-1', [
      { path: 'C:\\Project\\screenshot.png', name: 'screenshot.png' },
    ]);
    const turnStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    expect(turnStart.params).toEqual({
      threadId: 'thread-1', clientUserMessageId: 'client-1',
      input: [
        { type: 'text', text: 'Fix tests', text_elements: [] },
        { type: 'localImage', path: 'C:\\Project\\screenshot.png' },
      ],
    });
    child.process.stdout.emit('data', `${JSON.stringify({ id: turnStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await sending;
    expect(win.webContents.send.mock.calls.map((call) => call[1])).toContainEqual({
      type: 'thread-name-updated',
      threadId: 'thread-1',
      title: 'Fix tests',
    });

    const interrupting = manager.interrupt(paneId);
    const interrupt = child.writes.map(JSON.parse).find((message) => message.method === 'turn/interrupt');
    expect(interrupt.params).toEqual({ threadId: 'thread-1', turnId: 'turn-1' });
    child.process.stdout.emit('data', `${JSON.stringify({ id: interrupt.id, result: {} })}\n`);
    await interrupting;

    child.process.stdout.emit('data', `${JSON.stringify({
      id: 'approval-1', method: 'item/commandExecution/requestApproval',
      params: { itemId: 'cmd-1', command: 'npm test', cwd: 'C:\\Project', reason: null },
    })}\n`);
    await manager.respond(paneId, { kind: 'command-approval', requestId: 'approval-1', decision: 'accept' });
    expect(child.writes.map(JSON.parse)).toContainEqual({ id: 'approval-1', result: { decision: 'accept' } });
  });

  it('steers an active turn instead of queueing a new turn', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const firstSending = manager.sendMessage(paneId, 'First', 'client-1');
    const firstStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({ id: firstStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await firstSending;

    const steering = manager.sendMessage(paneId, 'Focus on the pane bug', 'client-2', [
      { path: 'C:\\Project\\pane.png', name: 'pane.png' },
    ]);
    const steer = child.writes.map(JSON.parse).find((message) => message.method === 'turn/steer');

    expect(steer.params).toEqual({
      threadId: 'thread-1',
      expectedTurnId: 'turn-1',
      clientUserMessageId: 'client-2',
      input: [
        { type: 'text', text: 'Focus on the pane bug', text_elements: [] },
        { type: 'localImage', path: 'C:\\Project\\pane.png' },
      ],
    });
    expect(child.writes.map(JSON.parse).filter((message) => message.method === 'turn/start')).toHaveLength(1);

    child.process.stdout.emit('data', `${JSON.stringify({
      id: steer.id, result: { turnId: 'turn-1' },
    })}\n`);
    await steering;
    expect(manager.getState(paneId)).toMatchObject({
      activeTurnId: 'turn-1',
      lifecycle: 'running',
    });
  });

  it('rejects a second submission while the first protocol request is pending', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const firstSending = manager.sendMessage(paneId, 'First', 'client-1');
    const firstStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    await expect(manager.sendMessage(paneId, 'Second', 'client-2'))
      .rejects.toThrow('A Codex GUI message is already being submitted');
    child.process.stdout.emit('data', `${JSON.stringify({
      id: firstStart.id, result: { turn: { id: 'turn-1' } },
    })}\n`);

    await firstSending;
    expect(child.writes.map(JSON.parse).filter((message) => message.method === 'turn/start')).toHaveLength(1);
  });

  it('does not resurrect a turn that completes before its start response arrives', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const firstSending = manager.sendMessage(paneId, 'First', 'client-1');
    const firstStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started', params: { turn: { id: 'turn-1' } },
    })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } },
    })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({
      id: firstStart.id, result: { turn: { id: 'turn-1' } },
    })}\n`);

    await firstSending;
    expect(manager.getState(paneId)?.activeTurnId).not.toBe('turn-1');
  });

  it('does not resurrect a turn that completes before its steer response arrives', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const firstSending = manager.sendMessage(paneId, 'First', 'client-1');
    const firstStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({ id: firstStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await firstSending;
    const steering = manager.sendMessage(paneId, 'Second', 'client-2');
    const steer = child.writes.map(JSON.parse).find((message) => message.method === 'turn/steer');

    child.process.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } },
    })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({ id: steer.id, result: { turnId: 'turn-1' } })}\n`);

    await steering;
    expect(manager.getState(paneId)).toMatchObject({ activeTurnId: null, lifecycle: 'ready' });
  });

  it('does not start a replacement turn when steering fails', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const firstSending = manager.sendMessage(paneId, 'First', 'client-1');
    const firstStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({ id: firstStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await firstSending;
    const steering = manager.sendMessage(paneId, 'Second', 'client-2');
    const steer = child.writes.map(JSON.parse).find((message) => message.method === 'turn/steer');
    child.process.stdout.emit('data', `${JSON.stringify({
      id: steer.id, error: { code: -32000, message: 'active turn changed' },
    })}\n`);

    await expect(steering).rejects.toThrow('active turn changed');
    expect(child.writes.map(JSON.parse).filter((message) => message.method === 'turn/start')).toHaveLength(1);
  });

  it('rejects a steer response for a different active turn', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const firstSending = manager.sendMessage(paneId, 'First', 'client-1');
    const firstStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({ id: firstStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await firstSending;
    const steering = manager.sendMessage(paneId, 'Second', 'client-2');
    const steer = child.writes.map(JSON.parse).find((message) => message.method === 'turn/steer');
    child.process.stdout.emit('data', `${JSON.stringify({ id: steer.id, result: { turnId: 'turn-2' } })}\n`);

    await expect(steering).rejects.toThrow('Codex steered a different active turn');
  });

  it('allows an image-only turn', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);

    const sending = manager.sendMessage(paneId, '', 'client-image', [
      { path: 'C:\\Project\\diagram.jpg', name: 'diagram.jpg' },
    ]);
    const turnStart = child.writes.map((line) => JSON.parse(line)).find((message) => message.method === 'turn/start');
    expect(turnStart.params.input).toEqual([{ type: 'localImage', path: 'C:\\Project\\diagram.jpg' }]);
    child.process.stdout.emit('data', `${JSON.stringify({ id: turnStart.id, result: { turn: { id: 'turn-image' } } })}\n`);
    await sending;
    expect((manager.getState(paneId)?.win as ReturnType<typeof fakeWindow>).webContents.send.mock.calls
      .map((call) => call[1])).toContainEqual({
        type: 'thread-name-updated',
        threadId: 'thread-1',
        title: 'Image conversation',
      });
  });

  it('coalesces streaming text deltas into a single renderer update', async () => {
    vi.useFakeTimers();
    try {
      const { manager, children } = setup();
      const win = fakeWindow();
      const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
      const child = children[0];
      await initialize(child);
      const sending = manager.sendMessage(paneId, 'Hi', 'client-1');
      const turnStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
      child.process.stdout.emit('data', `${JSON.stringify({ id: turnStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
      await sending;

      const sentDeltas = () => win.webContents.send.mock.calls
        .map((call) => call[1]).filter((event) => event.type === 'agent-text-delta');

      child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'msg-1', delta: 'Hel' } })}\n`);
      child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'msg-1', delta: 'lo' } })}\n`);
      expect(sentDeltas()).toHaveLength(0);

      vi.advanceTimersByTime(60);
      expect(sentDeltas()).toEqual([
        { type: 'agent-text-delta', turnId: 'turn-1', itemId: 'msg-1', delta: 'Hello' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes buffered deltas before the completed message so text is not reordered', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    const child = children[0];
    await initialize(child);
    const sending = manager.sendMessage(paneId, 'Hi', 'client-1');
    const turnStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({ id: turnStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await sending;

    child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'msg-1', delta: 'Hel' } })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'msg-1', delta: 'lo' } })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/completed', params: { turnId: 'turn-1', item: { type: 'agentMessage', id: 'msg-1', text: 'Hello!' } } })}\n`);

    const events = win.webContents.send.mock.calls.map((call) => call[1]);
    const deltaIndex = events.findIndex((event) => event.type === 'agent-text-delta' && event.delta === 'Hello');
    const completedIndex = events.findIndex((event) =>
      event.type === 'item-upsert' && event.item.id === 'msg-1' && event.item.status === 'completed');
    expect(deltaIndex).toBeGreaterThanOrEqual(0);
    expect(completedIndex).toBeGreaterThan(deltaIndex);
  });

  it('drops streamed deltas from the log once their item completes', async () => {
    const { manager, children } = setup();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', fakeWindow() as never);
    const child = children[0];
    await initialize(child);
    const sending = manager.sendMessage(paneId, 'Hi', 'client-1');
    const turnStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    child.process.stdout.emit('data', `${JSON.stringify({ id: turnStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await sending;

    child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'msg-1', delta: 'Hel' } })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'msg-1', delta: 'lo' } })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({ method: 'item/completed', params: { turnId: 'turn-1', item: { type: 'agentMessage', id: 'msg-1', text: 'Hello!' } } })}\n`);
    child.process.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })}\n`);
    await flush();

    const log = manager.getState(paneId)?.eventLog ?? [];
    expect(log.some((event) => event.type === 'agent-text-delta')).toBe(false);
    expect(log).toContainEqual(expect.objectContaining({
      type: 'item-upsert',
      item: expect.objectContaining({ id: 'msg-1', status: 'completed', text: 'Hello!' }),
    }));
  });

  it('rejects unsupported requests and restores normalized history in one renderer update', async () => {
    const { manager, children } = setup();
    const firstWindow = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', firstWindow as never);
    const child = children[0];
    await initialize(child);
    child.process.stdout.emit('data', '{"id":77,"method":"account/login","params":{}}\n');
    child.process.stdout.emit('data', '{"method":"warning","params":{"message":"Heads up"}}\n');

    expect(child.writes.map(JSON.parse)).toContainEqual({
      id: 77, error: { code: -32601, message: 'Unsupported app-server request: account/login' },
    });
    const nextWindow = fakeWindow(9);
    expect(manager.attachWindow(paneId, nextWindow as never)).toBe(true);
    const sent = nextWindow.webContents.send.mock.calls.map((call) => call[1]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'hydrate' });
    expect(sent[0].events).toContainEqual({ type: 'warning', message: 'Heads up' });
  });

  it('marks unexpected exits disconnected and starts a fresh process on restart', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    await initialize(children[0]);
    children[0].process.stderr.emit('data', 'process failed');
    children[0].process.emit('exit', 1);
    expect(manager.getState(paneId)).toMatchObject({ lifecycle: 'disconnected', threadId: null });

    await manager.restart(paneId);
    expect(children).toHaveLength(2);
    expect(manager.getState(paneId)?.eventLog).toEqual([
      { type: 'connection', state: 'starting' },
    ]);
  });

  it('kills all managed processes', () => {
    const { manager, children } = setup();
    manager.spawnCodexGui('project-1', 'C:\\One', fakeWindow() as never);
    manager.spawnCodexGui('project-1', 'C:\\Two', fakeWindow() as never);
    manager.killAll();
    expect(children.every((child) => (child.process.kill as ReturnType<typeof vi.fn>).mock.calls.length === 1)).toBe(true);
  });
});

it('launches codex.cmd through cmd.exe on Windows', () => {
  expect(resolveCodexAppServerCommand('C:\\Tools\\codex.cmd', 'win32', 'cmd.exe')).toEqual({
    exe: 'cmd.exe', args: ['/d', '/s', '/c', 'C:\\Tools\\codex.cmd', 'app-server', '--listen', 'stdio://'],
  });
});
