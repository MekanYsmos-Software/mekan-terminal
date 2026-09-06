import { spawn as spawnChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import type { CodexGuiEvent, CodexGuiResponse } from '@shared/codex-gui';
import { findCodex } from './pty-manager';
import { JsonLineRpcPeer, type RpcId } from './codex-gui/json-rpc';
import { buildServerResponse, mapNotification, mapServerRequest } from './codex-gui/protocol';

interface CodexGuiWindow {
  id: number;
  isDestroyed(): boolean;
  webContents: { send(channel: string, event: CodexGuiEvent): void };
}

interface ProcessStream {
  setEncoding(value: string): void;
  on(event: 'data', listener: (chunk: string) => void): unknown;
}

interface CodexGuiProcess {
  stdin: { write(value: string): unknown };
  stdout: ProcessStream;
  stderr: ProcessStream;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(): unknown;
}

interface ManagerDependencies {
  findCodex(): string | null;
  spawnProcess(
    command: string,
    args: string[],
    options: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      windowsHide: boolean;
      stdio: ['pipe', 'pipe', 'pipe'];
    },
  ): CodexGuiProcess;
  clientVersion(): string;
  platform: NodeJS.Platform;
  comspec: string;
}

interface PendingServerRequest {
  rpcId: RpcId;
  method: string;
  params: unknown;
}

interface PaneEntry {
  id: string;
  projectId: string;
  cwd: string;
  win: CodexGuiWindow;
  proc: CodexGuiProcess | null;
  peer: JsonLineRpcPeer | null;
  lifecycle: 'starting' | 'ready' | 'running' | 'disconnected' | 'closed';
  threadId: string | null;
  activeTurnId: string | null;
  eventLog: CodexGuiEvent[];
  pendingServerRequests: Map<string, PendingServerRequest>;
  stopping: boolean;
  stderrTail: string;
}

export function resolveCodexAppServerCommand(
  codexPath: string,
  platform: NodeJS.Platform,
  comspec: string,
): { exe: string; args: string[] } {
  const args = ['app-server', '--listen', 'stdio://'];
  return platform === 'win32' && codexPath.toLowerCase().endsWith('.cmd')
    ? { exe: comspec, args: ['/d', '/s', '/c', codexPath, ...args] }
    : { exe: codexPath, args };
}

export function createCodexGuiManager(overrides: Partial<ManagerDependencies> = {}) {
  const deps: ManagerDependencies = {
    findCodex,
    spawnProcess: (command, args, options) => spawnChild(command, args, options) as CodexGuiProcess,
    clientVersion: () => app.getVersion(),
    platform: process.platform,
    comspec: process.env.ComSpec || 'cmd.exe',
    ...overrides,
  };
  const entries = new Map<string, PaneEntry>();

  function requireText(value: string, label: string): string {
    const trimmed = value.trim();
    if (!trimmed) throw new Error(`${label} is required`);
    return trimmed;
  }

  function requireEntry(id: string): PaneEntry {
    const entry = entries.get(requireText(id, 'Pane id'));
    if (!entry || entry.lifecycle === 'closed') throw new Error(`Unknown Codex GUI pane: ${id}`);
    return entry;
  }

  function sendToWindow(entry: PaneEntry, event: CodexGuiEvent): void {
    if (!entry.win.isDestroyed()) {
      entry.win.webContents.send(`codex-gui:event:${entry.id}`, event);
    }
  }

  function applyEventState(entry: PaneEntry, event: CodexGuiEvent): void {
    if (event.type === 'thread-ready') entry.threadId = event.threadId;
    if (event.type === 'turn-started') {
      entry.activeTurnId = event.turnId;
      entry.lifecycle = 'running';
    }
    if (event.type === 'turn-completed' && entry.activeTurnId === event.turnId) {
      entry.activeTurnId = null;
      entry.lifecycle = 'ready';
    }
    if (event.type === 'connection') entry.lifecycle = event.state;
  }

  function emit(entry: PaneEntry, event: CodexGuiEvent): void {
    applyEventState(entry, event);
    entry.eventLog.push(event);
    sendToWindow(entry, event);
  }

  function disconnect(entry: PaneEntry, message: string): void {
    entry.peer?.close(new Error(message));
    entry.peer = null;
    entry.proc = null;
    entry.threadId = null;
    entry.activeTurnId = null;
    entry.pendingServerRequests.clear();
    emit(entry, { type: 'connection', state: 'disconnected', message });
  }

  function stopChild(entry: PaneEntry): void {
    entry.stopping = true;
    entry.peer?.close(new Error('Codex GUI session stopped'));
    entry.peer = null;
    const proc = entry.proc;
    entry.proc = null;
    try {
      proc?.kill();
    } catch {
      // The child may already have exited.
    }
  }

  function handleNotification(entry: PaneEntry, method: string, params: unknown): void {
    for (const event of mapNotification(method, params)) emit(entry, event);
  }

  function handleServerRequest(entry: PaneEntry, rpcId: RpcId, method: string, params: unknown): void {
    const event = mapServerRequest(rpcId, method, params);
    if (!event) {
      entry.peer?.respondError(rpcId, -32601, `Unsupported app-server request: ${method}`);
      return;
    }
    entry.pendingServerRequests.set(String(rpcId), { rpcId, method, params });
    emit(entry, event);
  }

  async function initializeEntry(entry: PaneEntry): Promise<void> {
    const peer = entry.peer;
    if (!peer) throw new Error('Codex app-server is not running');
    await peer.request('initialize', {
      clientInfo: { name: 'mekan-terminal', title: 'Mekan Terminal', version: deps.clientVersion() },
      capabilities: {
        experimentalApi: false,
        requestAttestation: false,
        optOutNotificationMethods: null,
        extensions: null,
      },
    });
    if (entry.peer !== peer) return;
    peer.notify('initialized', {});
    const started = await peer.request<{ thread: { id: string } }>('thread/start', {
      cwd: entry.cwd,
      ephemeral: true,
      serviceName: 'mekan_terminal',
    });
    if (entry.peer !== peer) return;
    const threadId = requireText(started.thread.id, 'Thread id');
    emit(entry, { type: 'thread-ready', threadId });
    emit(entry, { type: 'connection', state: 'ready' });
  }

  function launch(entry: PaneEntry): void {
    entry.stopping = false;
    entry.stderrTail = '';
    emit(entry, { type: 'connection', state: 'starting' });

    try {
      const codexPath = deps.findCodex();
      if (!codexPath) throw new Error('Codex CLI not found. Check the Codex installation or use the Codex TUI.');
      const command = resolveCodexAppServerCommand(codexPath, deps.platform, deps.comspec);
      const proc = deps.spawnProcess(command.exe, command.args, {
        cwd: entry.cwd,
        env: process.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      entry.proc = proc;
      proc.stdout.setEncoding('utf-8');
      proc.stderr.setEncoding('utf-8');

      const peer = new JsonLineRpcPeer({
        write: (line) => proc.stdin.write(line),
        onNotification: (method, params) => handleNotification(entry, method, params),
        onServerRequest: (id, method, params) => handleServerRequest(entry, id, method, params),
        onProtocolError: (error) => emit(entry, { type: 'warning', message: error.message }),
      });
      entry.peer = peer;
      proc.stdout.on('data', (chunk) => peer.feed(chunk));
      proc.stderr.on('data', (chunk) => {
        entry.stderrTail = `${entry.stderrTail}${chunk}`.slice(-4_000);
      });
      proc.on('error', (error) => {
        if (entry.stopping || entry.proc !== proc) return;
        disconnect(entry, error.message || 'Codex app-server failed to start.');
      });
      proc.on('exit', () => {
        if (entry.stopping || entry.proc !== proc) return;
        disconnect(entry, entry.stderrTail.trim() || 'Codex app-server exited unexpectedly.');
      });

      void initializeEntry(entry).catch((error) => {
        if (entry.stopping || entry.peer !== peer) return;
        const message = error instanceof Error ? error.message : String(error);
        stopChild(entry);
        entry.stopping = false;
        disconnect(entry, message);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      disconnect(entry, message);
    }
  }

  function spawnCodexGui(projectId: string, cwd: string, win: CodexGuiWindow): string {
    requireText(projectId, 'Project id');
    requireText(cwd, 'Working directory');
    const id = `codex-gui-${randomUUID()}`;
    const entry: PaneEntry = {
      id,
      projectId,
      cwd,
      win,
      proc: null,
      peer: null,
      lifecycle: 'starting',
      threadId: null,
      activeTurnId: null,
      eventLog: [],
      pendingServerRequests: new Map(),
      stopping: false,
      stderrTail: '',
    };
    entries.set(id, entry);
    launch(entry);
    return id;
  }

  async function sendMessage(id: string, text: string, clientMessageId: string): Promise<void> {
    const entry = requireEntry(id);
    const message = requireText(text, 'Message');
    const clientId = requireText(clientMessageId, 'Client message id');
    if (!entry.peer || !entry.threadId || entry.lifecycle === 'disconnected') {
      throw new Error('Codex GUI pane is not ready');
    }
    if (entry.activeTurnId) throw new Error('A Codex turn is already active');
    const result = await entry.peer.request<{ turn: { id: string } }>('turn/start', {
      threadId: entry.threadId,
      clientUserMessageId: clientId,
      input: [{ type: 'text', text: message, text_elements: [] }],
    });
    const turnId = requireText(result.turn.id, 'Turn id');
    if (!entry.activeTurnId) emit(entry, { type: 'turn-started', turnId });
  }

  async function interrupt(id: string): Promise<void> {
    const entry = requireEntry(id);
    if (!entry.peer || !entry.threadId || !entry.activeTurnId) {
      throw new Error('No active Codex turn to interrupt');
    }
    await entry.peer.request('turn/interrupt', {
      threadId: entry.threadId,
      turnId: entry.activeTurnId,
    });
  }

  async function respond(id: string, response: CodexGuiResponse): Promise<void> {
    const entry = requireEntry(id);
    const requestId = requireText(response.requestId, 'Request id');
    const pending = entry.pendingServerRequests.get(requestId);
    if (!pending || !entry.peer) throw new Error(`Unknown Codex GUI request: ${requestId}`);
    const payload = buildServerResponse(pending.method, pending.params, response);
    entry.peer.respond(pending.rpcId, payload);
    entry.pendingServerRequests.delete(requestId);
    emit(entry, { type: 'request-resolved', requestId });
  }

  async function restart(id: string): Promise<void> {
    const entry = requireEntry(id);
    stopChild(entry);
    entry.threadId = null;
    entry.activeTurnId = null;
    entry.pendingServerRequests.clear();
    entry.eventLog = [];
    sendToWindow(entry, { type: 'reset' });
    launch(entry);
  }

  function kill(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    stopChild(entry);
    entry.lifecycle = 'closed';
    entry.pendingServerRequests.clear();
    entry.eventLog = [];
    entries.delete(id);
  }

  function reassignWindow(id: string, win: CodexGuiWindow): boolean {
    const entry = entries.get(id);
    if (!entry) return false;
    entry.win = win;
    return true;
  }

  function attachWindow(id: string, win: CodexGuiWindow): boolean {
    const entry = entries.get(id);
    if (!entry) return false;
    entry.win = win;
    sendToWindow(entry, { type: 'reset' });
    for (const event of entry.eventLog) sendToWindow(entry, event);
    return true;
  }

  function listByProject(projectId: string): string[] {
    const ids: string[] = [];
    for (const entry of entries.values()) {
      if (entry.projectId === projectId) ids.push(entry.id);
    }
    return ids;
  }

  function killAll(): void {
    for (const id of [...entries.keys()]) kill(id);
  }

  return {
    spawnCodexGui,
    sendMessage,
    interrupt,
    respond,
    restart,
    kill,
    reassignWindow,
    attachWindow,
    listByProject,
    killAll,
    getState: (id: string) => entries.get(id),
  };
}

const manager = createCodexGuiManager();

export const spawnCodexGui = manager.spawnCodexGui;
export const sendMessage = manager.sendMessage;
export const interrupt = manager.interrupt;
export const respond = manager.respond;
export const restart = manager.restart;
export const kill = manager.kill;
export const reassignWindow = manager.reassignWindow;
export const attachWindow = manager.attachWindow;
export const listByProject = manager.listByProject;
export const killAll = manager.killAll;
