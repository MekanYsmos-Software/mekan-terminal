import { spawn as spawnChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import type {
  CodexGuiAction,
  CodexGuiCollaborationMode,
  CodexGuiControls,
  CodexGuiEvent,
  CodexGuiImageAttachment,
  CodexGuiModel,
  CodexGuiPermissionProfile,
  CodexGuiResponse,
  CodexGuiSettingsPatch,
  CodexGuiStatus,
} from '@shared/codex-gui';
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
  title: string | null;
  controls: CodexGuiControls | null;
  approvalPolicyBeforeBypass: unknown;
  eventLog: CodexGuiEvent[];
  pendingServerRequests: Map<string, PendingServerRequest>;
  submitting: boolean;
  generation: number;
  completionSequence: number;
  stopping: boolean;
  stderrTail: string;
  pendingDeltas: Map<string, DeltaEvent>;
  deltaFlushTimer: ReturnType<typeof setTimeout> | null;
}

type DeltaEvent = Extract<CodexGuiEvent, { type: 'agent-text-delta' | 'reasoning-delta' | 'command-output-delta' }>;

/**
 * Streaming deltas arrive faster than the renderer can usefully paint them —
 * many per second per pane. Coalescing them over a short window collapses the
 * per-token IPC and re-render storm into at most one update per window per pane,
 * which is what keeps several concurrent Codex GUI panes from locking up the
 * single renderer thread they share.
 */
const DELTA_COALESCE_MS = 50;

function deltaKey(event: CodexGuiEvent): string | null {
  switch (event.type) {
    case 'agent-text-delta':
      return `text:${event.itemId}`;
    case 'reasoning-delta':
      return `reasoning:${event.itemId}`;
    case 'command-output-delta':
      return `command:${event.itemId}`;
    default:
      return null;
  }
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeModels(values: unknown[] | undefined): CodexGuiModel[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const record = objectValue(value);
    if (!record || typeof record.id !== 'string' || typeof record.model !== 'string'
      || typeof record.displayName !== 'string') return [];
    const efforts = Array.isArray(record.supportedReasoningEfforts)
      ? record.supportedReasoningEfforts.flatMap((option) => {
          const item = objectValue(option);
          return item && typeof item.reasoningEffort === 'string'
            ? [{
                reasoningEffort: item.reasoningEffort,
                description: typeof item.description === 'string' ? item.description : '',
              }]
            : [];
        })
      : [];
    const tiers = Array.isArray(record.serviceTiers)
      ? record.serviceTiers.flatMap((tier) => {
          const item = objectValue(tier);
          return item && typeof item.id === 'string' && typeof item.name === 'string'
            ? [{
                id: item.id,
                name: item.name,
                description: typeof item.description === 'string' ? item.description : '',
              }]
            : [];
        })
      : [];
    return [{
      id: record.id,
      model: record.model,
      displayName: record.displayName,
      description: typeof record.description === 'string' ? record.description : '',
      supportedReasoningEfforts: efforts,
      defaultReasoningEffort: typeof record.defaultReasoningEffort === 'string'
        ? record.defaultReasoningEffort
        : efforts[0]?.reasoningEffort ?? 'medium',
      supportsPersonality: record.supportsPersonality === true,
      serviceTiers: tiers,
      defaultServiceTier: typeof record.defaultServiceTier === 'string' ? record.defaultServiceTier : null,
      isDefault: record.isDefault === true,
    }];
  });
}

function normalizePermissions(values: unknown[] | undefined): CodexGuiPermissionProfile[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const record = objectValue(value);
    return record && typeof record.id === 'string'
      ? [{
          id: record.id,
          description: typeof record.description === 'string' ? record.description : null,
          allowed: record.allowed === true,
        }]
      : [];
  });
}

function normalizeCollaborationModes(values: unknown[] | undefined): CodexGuiCollaborationMode[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const record = objectValue(value);
    if (!record || typeof record.name !== 'string'
      || (record.mode !== 'default' && record.mode !== 'plan')) return [];
    return [{
      name: record.name,
      mode: record.mode,
      model: typeof record.model === 'string' ? record.model : null,
      reasoningEffort: typeof record.reasoning_effort === 'string' ? record.reasoning_effort : null,
    }];
  });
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
    if (event.type === 'thread-name-updated') entry.title = event.title;
    if (event.type === 'controls-updated') entry.controls = event.controls;
    if (event.type === 'turn-started') {
      entry.activeTurnId = event.turnId;
      entry.lifecycle = 'running';
    }
    if (event.type === 'turn-completed') {
      entry.completionSequence += 1;
      if (entry.activeTurnId === event.turnId) {
        entry.activeTurnId = null;
        entry.lifecycle = 'ready';
      }
    }
    if (event.type === 'connection') entry.lifecycle = event.state;
  }

  function emitRaw(entry: PaneEntry, event: CodexGuiEvent): void {
    applyEventState(entry, event);
    entry.eventLog.push(event);
    sendToWindow(entry, event);
  }

  function flushDeltas(entry: PaneEntry): void {
    if (entry.deltaFlushTimer) {
      clearTimeout(entry.deltaFlushTimer);
      entry.deltaFlushTimer = null;
    }
    if (entry.pendingDeltas.size === 0) return;
    const pending = [...entry.pendingDeltas.values()];
    entry.pendingDeltas.clear();
    for (const event of pending) emitRaw(entry, event);
  }

  function clearDeltaBuffer(entry: PaneEntry): void {
    if (entry.deltaFlushTimer) {
      clearTimeout(entry.deltaFlushTimer);
      entry.deltaFlushTimer = null;
    }
    entry.pendingDeltas.clear();
  }

  function emit(entry: PaneEntry, event: CodexGuiEvent): void {
    const key = deltaKey(event);
    if (key === null) {
      // A non-delta event fixes ordering: everything buffered so far must reach
      // the renderer before it, or a late-flushed append would land after the
      // completed item that supersedes it.
      flushDeltas(entry);
      emitRaw(entry, event);
      return;
    }
    const delta = event as DeltaEvent;
    const existing = entry.pendingDeltas.get(key);
    entry.pendingDeltas.set(key, existing
      ? { ...existing, delta: `${existing.delta}${delta.delta}` }
      : delta);
    if (!entry.deltaFlushTimer) {
      entry.deltaFlushTimer = setTimeout(() => {
        entry.deltaFlushTimer = null;
        flushDeltas(entry);
      }, DELTA_COALESCE_MS);
    }
  }

  function pruneDeltaLog(entry: PaneEntry): void {
    const completedItemIds = new Set(
      entry.eventLog
        .filter((event) => event.type === 'item-upsert' && event.item.status !== 'in-progress')
        .map((event) => (event as Extract<CodexGuiEvent, { type: 'item-upsert' }>).item.id),
    );
    // Deltas only ever append to an item the completed upsert already carries in
    // full, so once the item is done its deltas are redundant. Dropping them
    // bounds the replayed log to O(items) instead of O(tokens).
    entry.eventLog = entry.eventLog.filter((event) => {
      if (deltaKey(event) === null) return true;
      return !completedItemIds.has((event as DeltaEvent).itemId);
    });
  }

  function disconnect(entry: PaneEntry, message: string): void {
    clearDeltaBuffer(entry);
    entry.generation += 1;
    entry.peer?.close(new Error(message));
    entry.peer = null;
    entry.proc = null;
    entry.threadId = null;
    entry.activeTurnId = null;
    entry.submitting = false;
    entry.pendingServerRequests.clear();
    emit(entry, { type: 'connection', state: 'disconnected', message });
  }

  function stopChild(entry: PaneEntry): void {
    clearDeltaBuffer(entry);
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
    if (method === 'thread/settings/updated') {
      const notification = objectValue(params);
      const settings = objectValue(notification?.threadSettings);
      if (!settings || notification?.threadId !== entry.threadId || !entry.controls) return;
      const sandboxPolicy = objectValue(settings.sandboxPolicy);
      const activePermissionProfile = objectValue(settings.activePermissionProfile);
      const collaborationMode = objectValue(settings.collaborationMode);
      const mode = collaborationMode?.mode;
      const personality = settings.personality;
      const permission = typeof activePermissionProfile?.id === 'string'
        ? activePermissionProfile.id
        : entry.controls.permission;
      const controls: CodexGuiControls = {
        ...entry.controls,
        model: typeof settings.model === 'string' ? settings.model : entry.controls.model,
        effort: typeof settings.effort === 'string' || settings.effort === null
          ? settings.effort
          : entry.controls.effort,
        permission,
        approvalPolicy: settings.approvalPolicy ?? entry.controls.approvalPolicy,
        sandbox: typeof sandboxPolicy?.type === 'string' ? sandboxPolicy.type : entry.controls.sandbox,
        collaborationMode: mode === 'default' || mode === 'plan'
          ? mode
          : entry.controls.collaborationMode,
        personality: personality === 'none' || personality === 'friendly' || personality === 'pragmatic'
          ? personality
          : personality === null ? null : entry.controls.personality,
        serviceTier: typeof settings.serviceTier === 'string' || settings.serviceTier === null
          ? settings.serviceTier
          : entry.controls.serviceTier,
      };
      if (permission !== ':danger-full-access') {
        entry.approvalPolicyBeforeBypass = controls.approvalPolicy;
      }
      emit(entry, { type: 'controls-updated', controls });
      return;
    }
    for (const event of mapNotification(method, params)) {
      emit(entry, event);
      if (event.type === 'turn-completed') {
        pruneDeltaLog(entry);
      }
    }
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
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: null,
        extensions: null,
      },
    });
    if (entry.peer !== peer) return;
    peer.notify('initialized', {});
    const started = await peer.request<{
      thread: { id: string };
      model: string;
      serviceTier?: string | null;
      approvalPolicy?: unknown;
      sandbox?: { type?: string };
      activePermissionProfile?: { id?: string } | null;
      reasoningEffort?: string | null;
    }>('thread/start', {
      cwd: entry.cwd,
      ephemeral: true,
      serviceName: 'mekan_terminal',
    });
    if (entry.peer !== peer) return;
    const threadId = requireText(started.thread.id, 'Thread id');
    emit(entry, { type: 'thread-ready', threadId });

    const controls: CodexGuiControls = {
      model: requireText(started.model, 'Model'),
      effort: started.reasoningEffort ?? null,
      permission: started.activePermissionProfile?.id ?? null,
      approvalPolicy: started.approvalPolicy ?? null,
      sandbox: started.sandbox?.type ?? 'unknown',
      collaborationMode: 'default',
      personality: null,
      serviceTier: started.serviceTier ?? null,
      models: [],
      permissions: [],
      collaborationModes: [],
    };
    entry.approvalPolicyBeforeBypass = controls.approvalPolicy;
    emit(entry, { type: 'controls-updated', controls });
    emit(entry, { type: 'connection', state: 'ready' });

    const [modelsResult, permissionsResult, modesResult] = await Promise.allSettled([
      peer.request<{ data?: unknown[] }>('model/list', { limit: 100, includeHidden: false }),
      peer.request<{ data?: unknown[] }>('permissionProfile/list', { cwd: entry.cwd, limit: 100 }),
      peer.request<{ data?: unknown[] }>('collaborationMode/list', {}),
    ]);
    if (entry.peer !== peer) return;

    const models = modelsResult.status === 'fulfilled'
      ? normalizeModels(modelsResult.value.data)
      : [];
    const permissions = permissionsResult.status === 'fulfilled'
      ? normalizePermissions(permissionsResult.value.data)
      : [];
    const collaborationModes = modesResult.status === 'fulfilled'
      ? normalizeCollaborationModes(modesResult.value.data)
      : [];
    emit(entry, {
      type: 'controls-updated',
      controls: { ...controls, models, permissions, collaborationModes },
    });
    if ([modelsResult, permissionsResult, modesResult].some((result) => result.status === 'rejected')) {
      emit(entry, { type: 'warning', message: 'Some Codex controls could not be loaded.' });
    }
  }

  function launch(entry: PaneEntry): void {
    entry.generation += 1;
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
      title: null,
      controls: null,
      approvalPolicyBeforeBypass: null,
      eventLog: [],
      pendingServerRequests: new Map(),
      submitting: false,
      generation: 0,
      completionSequence: 0,
      stopping: false,
      stderrTail: '',
      pendingDeltas: new Map(),
      deltaFlushTimer: null,
    };
    entries.set(id, entry);
    launch(entry);
    return id;
  }

  async function submitMessage(
    entry: PaneEntry,
    text: string,
    clientMessageId: string,
    images: CodexGuiImageAttachment[],
  ): Promise<void> {
    if (!entry.peer || !entry.threadId || entry.lifecycle === 'disconnected') {
      throw new Error('Codex GUI pane is not ready');
    }
    if (entry.submitting) throw new Error('A Codex GUI message is already being submitted');
    const peer = entry.peer;
    const threadId = entry.threadId;
    const activeTurnId = entry.activeTurnId;
    const generation = entry.generation;
    const completionSequence = entry.completionSequence;
    const input = [
      ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
      ...images.map((image) => ({ type: 'localImage', path: image.path })),
    ];
    entry.submitting = true;
    try {
      if (activeTurnId) {
        const result = await peer.request<{ turnId: string }>('turn/steer', {
          threadId,
          expectedTurnId: activeTurnId,
          clientUserMessageId: clientMessageId,
          input,
        });
        if (entry.peer !== peer || entry.generation !== generation) return;
        if (requireText(result.turnId, 'Turn id') !== activeTurnId) {
          throw new Error('Codex steered a different active turn');
        }
      } else {
        const result = await peer.request<{ turn: { id: string } }>('turn/start', {
          threadId,
          clientUserMessageId: clientMessageId,
          input,
        });
        if (entry.peer !== peer || entry.generation !== generation) return;
        const turnId = requireText(result.turn.id, 'Turn id');
        if (!entry.title) {
          const title = text ? text.replace(/\s+/g, ' ').slice(0, 60) : 'Image conversation';
          emit(entry, { type: 'thread-name-updated', threadId, title });
        }
        if (entry.completionSequence === completionSequence && !entry.activeTurnId) {
          emit(entry, { type: 'turn-started', turnId });
        }
      }
    } finally {
      if (entry.peer === peer && entry.generation === generation) {
        entry.submitting = false;
      }
    }
  }

  async function sendMessage(
    id: string,
    text: string,
    clientMessageId: string,
    images: CodexGuiImageAttachment[] = [],
  ): Promise<void> {
    const entry = requireEntry(id);
    const message = text.trim();
    const clientId = requireText(clientMessageId, 'Client message id');
    if (images.length > 8) throw new Error('A maximum of 8 images can be attached');
    const normalizedImages = images.map((image) => ({
      ...image,
      path: requireText(image.path, 'Image path'),
    }));
    if (!message && normalizedImages.length === 0) throw new Error('Message or image is required');
    if (!entry.peer || !entry.threadId || entry.lifecycle === 'disconnected') {
      throw new Error('Codex GUI pane is not ready');
    }
    await submitMessage(entry, message, clientId, normalizedImages);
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

  async function updateSettings(id: string, patch: CodexGuiSettingsPatch): Promise<void> {
    const entry = requireEntry(id);
    if (!entry.peer || !entry.threadId || !entry.controls || entry.lifecycle === 'disconnected') {
      throw new Error('Codex GUI pane is not ready');
    }
    if (entry.activeTurnId) throw new Error('Codex settings cannot change during an active turn');
    const controls = entry.controls;
    const params: Record<string, unknown> = { threadId: entry.threadId };
    let next = { ...controls };

    if (patch.model !== undefined) {
      const model = controls.models.find((candidate) => candidate.model === patch.model);
      if (!model) throw new Error(`Unknown Codex model: ${patch.model}`);
      params.model = model.model;
      next.model = model.model;
      if (!model.supportedReasoningEfforts.some((option) => option.reasoningEffort === next.effort)) {
        params.effort = model.defaultReasoningEffort;
        next.effort = model.defaultReasoningEffort;
      }
      if (!model.supportsPersonality) next.personality = null;
      if (next.serviceTier && !model.serviceTiers.some((tier) => tier.id === next.serviceTier)) {
        params.serviceTier = null;
        next.serviceTier = null;
      }
    }
    if (patch.effort !== undefined) {
      const model = controls.models.find((candidate) => candidate.model === next.model);
      if (!model?.supportedReasoningEfforts.some((option) => option.reasoningEffort === patch.effort)) {
        throw new Error(`Unsupported reasoning effort: ${patch.effort}`);
      }
      params.effort = patch.effort;
      next.effort = patch.effort;
    }
    if (patch.permission !== undefined) {
      const permission = controls.permissions.find((candidate) => candidate.id === patch.permission);
      if (!permission?.allowed) throw new Error(`Unavailable permission profile: ${patch.permission}`);
      params.permissions = permission.id;
      next.permission = permission.id;
      if (permission.id === ':danger-full-access') {
        if (controls.permission !== ':danger-full-access') {
          entry.approvalPolicyBeforeBypass = controls.approvalPolicy;
        }
        params.approvalPolicy = 'never';
        next.approvalPolicy = 'never';
        next.sandbox = 'dangerFullAccess';
      } else if (controls.permission === ':danger-full-access') {
        params.approvalPolicy = entry.approvalPolicyBeforeBypass ?? 'on-request';
        next.approvalPolicy = params.approvalPolicy;
      }
    }
    if (patch.collaborationMode !== undefined) {
      const mode = controls.collaborationModes.find((candidate) => candidate.mode === patch.collaborationMode);
      if (!mode) throw new Error(`Unavailable collaboration mode: ${patch.collaborationMode}`);
      const modeModel = mode.model ?? next.model;
      params.collaborationMode = {
        mode: mode.mode,
        settings: {
          model: modeModel,
          reasoning_effort: mode.reasoningEffort,
          developer_instructions: null,
        },
      };
      next.collaborationMode = mode.mode;
      next.model = modeModel;
      next.effort = mode.reasoningEffort;
    }
    if (patch.personality !== undefined) {
      const model = controls.models.find((candidate) => candidate.model === next.model);
      if (!model?.supportsPersonality) throw new Error('The selected model does not support personalities');
      params.personality = patch.personality;
      next.personality = patch.personality;
    }
    if (patch.serviceTier !== undefined) {
      const model = controls.models.find((candidate) => candidate.model === next.model);
      if (patch.serviceTier !== null && !model?.serviceTiers.some((tier) => tier.id === patch.serviceTier)) {
        throw new Error(`Unavailable service tier: ${patch.serviceTier}`);
      }
      params.serviceTier = patch.serviceTier;
      next.serviceTier = patch.serviceTier;
    }
    if (Object.keys(params).length === 1) return;
    await entry.peer.request('thread/settings/update', params);
    if (entry.controls === controls) emit(entry, { type: 'controls-updated', controls: next });
  }

  async function runAction(id: string, action: CodexGuiAction): Promise<void> {
    if (action !== 'compact' && action !== 'review') {
      throw new Error(`Unknown Codex action: ${String(action)}`);
    }
    const entry = requireEntry(id);
    if (!entry.peer || !entry.threadId || entry.lifecycle === 'disconnected') {
      throw new Error('Codex GUI pane is not ready');
    }
    if (entry.activeTurnId) throw new Error('This action is unavailable during an active turn');
    if (action === 'compact') {
      await entry.peer.request('thread/compact/start', { threadId: entry.threadId });
      emit(entry, { type: 'warning', message: 'Conversation context compacted.' });
      return;
    }
    const result = await entry.peer.request<{ turn?: { id?: string } }>('review/start', {
      threadId: entry.threadId,
      target: { type: 'uncommittedChanges' },
      delivery: 'inline',
    });
    const turnId = result.turn?.id;
    if (turnId && !entry.activeTurnId) emit(entry, { type: 'turn-started', turnId });
  }

  function getStatus(id: string): CodexGuiStatus {
    const entry = requireEntry(id);
    if (!entry.threadId || !entry.controls) throw new Error('Codex GUI pane is not ready');
    return {
      threadId: entry.threadId,
      activeTurnId: entry.activeTurnId,
      model: entry.controls.model,
      effort: entry.controls.effort,
      permission: entry.controls.permission,
      collaborationMode: entry.controls.collaborationMode,
      personality: entry.controls.personality,
      serviceTier: entry.controls.serviceTier,
    };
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
    entry.title = null;
    entry.controls = null;
    entry.activeTurnId = null;
    entry.submitting = false;
    entry.completionSequence = 0;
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
    sendToWindow(entry, { type: 'hydrate', events: entry.eventLog });
    return true;
  }

  function getPaneCwd(id: string, win: CodexGuiWindow): string {
    const entry = requireEntry(id);
    if (entry.win.id !== win.id) throw new Error('Codex GUI pane belongs to another window');
    return entry.cwd;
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
    updateSettings,
    runAction,
    getStatus,
    interrupt,
    respond,
    restart,
    kill,
    reassignWindow,
    attachWindow,
    getPaneCwd,
    listByProject,
    killAll,
    getState: (id: string) => entries.get(id),
  };
}

const manager = createCodexGuiManager();

export const spawnCodexGui = manager.spawnCodexGui;
export const sendMessage = manager.sendMessage;
export const updateSettings = manager.updateSettings;
export const runAction = manager.runAction;
export const getStatus = manager.getStatus;
export const interrupt = manager.interrupt;
export const respond = manager.respond;
export const restart = manager.restart;
export const kill = manager.kill;
export const reassignWindow = manager.reassignWindow;
export const attachWindow = manager.attachWindow;
export const getPaneCwd = manager.getPaneCwd;
export const listByProject = manager.listByProject;
export const killAll = manager.killAll;
