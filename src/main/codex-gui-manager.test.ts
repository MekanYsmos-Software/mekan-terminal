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
  child.process.stdout.emit('data', `${JSON.stringify({ id: start.id, result: { thread: { id: 'thread-1' } } })}\n`);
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

  it('sends messages, interrupts turns, and completes approvals', async () => {
    const { manager, children } = setup();
    const win = fakeWindow();
    const paneId = manager.spawnCodexGui('project-1', 'C:\\Project', win as never);
    const child = children[0];
    await initialize(child);

    const sending = manager.sendMessage(paneId, 'Fix tests', 'client-1');
    const turnStart = child.writes.map(JSON.parse).find((message) => message.method === 'turn/start');
    expect(turnStart.params).toEqual({
      threadId: 'thread-1', clientUserMessageId: 'client-1',
      input: [{ type: 'text', text: 'Fix tests', text_elements: [] }],
    });
    child.process.stdout.emit('data', `${JSON.stringify({ id: turnStart.id, result: { turn: { id: 'turn-1' } } })}\n`);
    await sending;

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

  it('rejects unsupported requests and replays normalized events after reset', async () => {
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
    expect(sent[0]).toEqual({ type: 'reset' });
    expect(sent).toContainEqual({ type: 'warning', message: 'Heads up' });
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
