import { create } from 'zustand';
import type {
  CodexGuiEvent,
  CodexGuiImageAttachment,
  CodexGuiItem,
  CodexGuiSessionState,
  CodexGuiStoredRequest,
} from '@shared/codex-gui';

export type CodexTimelineSourceNode =
  | { kind: 'item'; item: CodexGuiItem }
  | { kind: 'request'; request: CodexGuiStoredRequest };

type CommandItem = Extract<CodexGuiItem, { kind: 'command' }>;
type FileChangeItem = Extract<CodexGuiItem, { kind: 'file-change' }>;

export type CodexTimelineNode =
  | CodexTimelineSourceNode
  | { kind: 'command-group'; label: string; failed: boolean; items: CommandItem[] }
  | { kind: 'file-group'; label: string; failed: boolean; items: FileChangeItem[] };

export function createCodexGuiSession(): CodexGuiSessionState {
  return {
    connection: 'starting',
    threadId: null,
    title: null,
    activeTurnId: null,
    timelineOrder: [],
    items: {},
    requests: {},
    controls: null,
    error: null,
    notice: null,
  };
}

function upsertItem(state: CodexGuiSessionState, item: CodexGuiItem): CodexGuiSessionState {
  const isNew = !state.items[item.id];
  const existing = state.items[item.id];
  const nextItem = existing?.kind === 'user' && item.kind === 'user'
    ? {
        ...item,
        images: item.images.map((image) => ({
          ...image,
          previewUrl: image.previewUrl
            ?? existing.images.find((candidate) => candidate.path === image.path)?.previewUrl,
        })),
      }
    : item;
  return {
    ...state,
    timelineOrder: isNew
      ? [...state.timelineOrder, { kind: 'item', id: item.id }]
      : state.timelineOrder,
    items: { ...state.items, [item.id]: nextItem },
  };
}

function releaseBlobPreviews(session: CodexGuiSessionState): void {
  for (const item of Object.values(session.items)) {
    if (item.kind !== 'user') continue;
    for (const image of item.images) {
      if (image.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(image.previewUrl);
    }
  }
}

function provisionalAssistant(
  state: CodexGuiSessionState,
  turnId: string,
  itemId: string,
): Extract<CodexGuiItem, { kind: 'assistant' }> {
  const existing = state.items[itemId];
  if (existing?.kind === 'assistant') return existing;
  return { id: itemId, turnId, kind: 'assistant', status: 'in-progress', text: '', phase: null };
}

function provisionalReasoning(
  state: CodexGuiSessionState,
  turnId: string,
  itemId: string,
): Extract<CodexGuiItem, { kind: 'reasoning' }> {
  const existing = state.items[itemId];
  if (existing?.kind === 'reasoning') return existing;
  return { id: itemId, turnId, kind: 'reasoning', status: 'in-progress', summary: '' };
}

export function reduceCodexGuiEvent(
  state: CodexGuiSessionState,
  event: CodexGuiEvent,
): CodexGuiSessionState {
  switch (event.type) {
    case 'hydrate':
      return event.events.reduce(reduceCodexGuiEvent, createCodexGuiSession());
    case 'reset':
      return createCodexGuiSession();
    case 'connection':
      return {
        ...state,
        connection: event.state,
        error: event.state === 'disconnected' ? event.message ?? 'Codex GUI disconnected.' : null,
        notice: null,
      };
    case 'thread-ready':
      return { ...state, threadId: event.threadId };
    case 'thread-name-updated':
      return { ...state, title: event.title };
    case 'turn-started':
      return { ...state, activeTurnId: event.turnId, connection: 'running', error: null };
    case 'turn-completed':
      if (state.activeTurnId !== event.turnId) return state;
      return {
        ...state,
        activeTurnId: null,
        connection: 'ready',
        error: event.error,
      };
    case 'item-upsert':
      return upsertItem(state, event.item);
    case 'agent-text-delta': {
      const item = provisionalAssistant(state, event.turnId, event.itemId);
      return upsertItem(state, { ...item, text: `${item.text}${event.delta}` });
    }
    case 'reasoning-delta': {
      const item = provisionalReasoning(state, event.turnId, event.itemId);
      return upsertItem(state, { ...item, summary: `${item.summary}${event.delta}` });
    }
    case 'command-output-delta': {
      const existing = state.items[event.itemId];
      const item: CommandItem = existing?.kind === 'command'
        ? existing
        : {
            id: event.itemId,
            turnId: state.activeTurnId ?? '',
            kind: 'command',
            status: 'in-progress',
            command: '',
            cwd: '',
            output: '',
            exitCode: null,
            durationMs: null,
          };
      return upsertItem(state, { ...item, output: `${item.output}${event.delta}` });
    }
    case 'file-changes-updated': {
      const existing = state.items[event.itemId];
      const item: FileChangeItem = existing?.kind === 'file-change'
        ? existing
        : {
            id: event.itemId,
            turnId: state.activeTurnId ?? '',
            kind: 'file-change',
            status: 'in-progress',
            changes: [],
          };
      return upsertItem(state, { ...item, changes: event.changes });
    }
    case 'mcp-progress': {
      const existing = state.items[event.itemId];
      if (existing?.kind !== 'mcp') return state;
      return upsertItem(state, { ...existing, progress: event.message });
    }
    case 'request-opened': {
      const id = event.request.requestId;
      const isNew = !state.requests[id];
      return {
        ...state,
        timelineOrder: isNew
          ? [...state.timelineOrder, { kind: 'request', id }]
          : state.timelineOrder,
        requests: { ...state.requests, [id]: { ...event.request, resolved: false } },
      };
    }
    case 'request-resolved': {
      const request = state.requests[event.requestId];
      if (!request || request.resolved) return state;
      return {
        ...state,
        requests: {
          ...state.requests,
          [event.requestId]: { ...request, resolved: true },
        },
      };
    }
    case 'controls-updated':
      return { ...state, controls: event.controls };
    case 'warning':
      return { ...state, notice: event.message };
  }
}

function isFailed(item: CodexGuiItem): boolean {
  return item.status === 'failed' || item.status === 'declined';
}

function commandGroup(items: CommandItem[]): Extract<CodexTimelineNode, { kind: 'command-group' }> {
  const active = items.some((item) => item.status === 'in-progress');
  const count = items.length;
  const label = active
    ? count === 1 ? 'Running command' : `Running ${count} commands`
    : count === 1 ? 'Ran command' : `Ran ${count} commands`;
  return { kind: 'command-group', label, failed: items.some(isFailed), items };
}

function fileGroup(items: FileChangeItem[]): Extract<CodexTimelineNode, { kind: 'file-group' }> {
  const active = items.some((item) => item.status === 'in-progress');
  const count = items.reduce((total, item) => total + item.changes.length, 0);
  const label = active
    ? count === 1 ? 'Changing file' : `Changing ${count} files`
    : count === 1 ? 'Changed file' : `Changed ${count} files`;
  return { kind: 'file-group', label, failed: items.some(isFailed), items };
}

/**
 * Equality check for `React.memo` on an activity group. `groupCodexTimeline`
 * builds a fresh node object every render, so a plain shallow compare never
 * matches; comparing the grouped items by reference does, because the reducer
 * only replaces the item a delta touches. The label and failed flag derive from
 * the items, so identical item references imply an identical rendered group.
 */
export function sameCodexActivityNode(
  prev: Extract<CodexTimelineNode, { kind: 'command-group' | 'file-group' }>,
  next: Extract<CodexTimelineNode, { kind: 'command-group' | 'file-group' }>,
): boolean {
  return prev.kind === next.kind
    && prev.items.length === next.items.length
    && prev.items.every((item, index) => item === next.items[index]);
}

export function groupCodexTimeline(source: CodexTimelineSourceNode[]): CodexTimelineNode[] {
  const grouped: CodexTimelineNode[] = [];
  let index = 0;

  while (index < source.length) {
    const current = source[index];
    if (current.kind !== 'item' || (current.item.kind !== 'command' && current.item.kind !== 'file-change')) {
      grouped.push(current);
      index += 1;
      continue;
    }

    const category = current.item.kind;
    const turnId = current.item.turnId;
    const items: CodexGuiItem[] = [current.item];
    index += 1;
    while (index < source.length) {
      const next = source[index];
      if (next.kind !== 'item' || next.item.kind !== category || next.item.turnId !== turnId) break;
      items.push(next.item);
      index += 1;
    }
    grouped.push(category === 'command'
      ? commandGroup(items as CommandItem[])
      : fileGroup(items as FileChangeItem[]));
  }

  return grouped;
}

interface CodexGuiStore {
  sessions: Record<string, CodexGuiSessionState>;
  ensureSession(paneId: string): void;
  addOptimisticUserMessage(paneId: string, id: string, text: string, images?: CodexGuiImageAttachment[]): void;
  markOptimisticUserMessageFailed(paneId: string, id: string): void;
  handleEvent(paneId: string, event: CodexGuiEvent): void;
  removeSession(paneId: string): void;
}

export const useCodexGuiStore = create<CodexGuiStore>((set) => ({
  sessions: {},
  ensureSession(paneId) {
    set((state) => state.sessions[paneId]
      ? state
      : { sessions: { ...state.sessions, [paneId]: createCodexGuiSession() } });
  },
  addOptimisticUserMessage(paneId, id, text, images = []) {
    set((state) => {
      const session = state.sessions[paneId] ?? createCodexGuiSession();
      const item: CodexGuiItem = {
        id,
        turnId: session.activeTurnId ?? '',
        kind: 'user',
        status: 'completed',
        text,
        images,
      };
      return { sessions: { ...state.sessions, [paneId]: upsertItem(session, item) } };
    });
  },
  markOptimisticUserMessageFailed(paneId, id) {
    set((state) => {
      const session = state.sessions[paneId];
      const item = session?.items[id];
      if (!session || item?.kind !== 'user') return state;
      return {
        sessions: {
          ...state.sessions,
          [paneId]: upsertItem(session, { ...item, status: 'failed' }),
        },
      };
    });
  },
  handleEvent(paneId, event) {
    set((state) => {
      const current = state.sessions[paneId] ?? createCodexGuiSession();
      if (event.type === 'reset' || event.type === 'hydrate') releaseBlobPreviews(current);
      return {
        sessions: {
          ...state.sessions,
          [paneId]: reduceCodexGuiEvent(current, event),
        },
      };
    });
  },
  removeSession(paneId) {
    set((state) => {
      if (!state.sessions[paneId]) return state;
      releaseBlobPreviews(state.sessions[paneId]);
      const sessions = { ...state.sessions };
      delete sessions[paneId];
      return { sessions };
    });
  },
}));

export function resolveCodexTimeline(state: CodexGuiSessionState): CodexTimelineSourceNode[] {
  const timeline: CodexTimelineSourceNode[] = [];
  for (const entry of state.timelineOrder) {
    if (entry.kind === 'item') {
      const item = state.items[entry.id];
      if (item) timeline.push({ kind: 'item', item });
    } else {
      const request = state.requests[entry.id];
      if (request) timeline.push({ kind: 'request', request });
    }
  }
  return timeline;
}
