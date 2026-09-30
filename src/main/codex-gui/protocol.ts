import type {
  CodexGuiEvent,
  CodexGuiFileChange,
  CodexGuiItem,
  CodexGuiItemStatus,
  CodexGuiQuestion,
  CodexGuiResponse,
} from '../../shared/codex-gui';
import type { RpcId } from './json-rpc';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : {};
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeStatus(value: unknown, fallback: CodexGuiItemStatus = 'in-progress'): CodexGuiItemStatus {
  if (value === 'completed') return 'completed';
  if (value === 'failed') return 'failed';
  if (value === 'declined') return 'declined';
  if (value === 'interrupted' || value === 'cancelled' || value === 'canceled') return 'interrupted';
  return fallback;
}

function normalizeChanges(value: unknown): CodexGuiFileChange[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const change = asRecord(entry);
    return {
      path: stringValue(change.path),
      kind: stringValue(change.kind) || 'update',
      diff: stringValue(change.diff),
    };
  }).filter((change) => change.path || change.diff);
}

function imageName(imagePath: string): string {
  return imagePath.split(/[\\/]/).pop() || 'Image';
}

function webSearchLabel(query: string, rawAction: unknown): string {
  const action = asRecord(rawAction);
  const actionType = stringValue(action.type);
  let detail = query;

  if (actionType === 'search') {
    detail = stringValue(action.query) || (Array.isArray(action.queries)
      ? action.queries.map(stringValue).filter(Boolean).join(', ')
      : '') || query;
  } else if (actionType === 'openPage') {
    detail = stringValue(action.url) || query;
  } else if (actionType === 'findInPage') {
    detail = [stringValue(action.pattern), stringValue(action.url)].filter(Boolean).join(' · ') || query;
  }

  return detail ? `Web search · ${detail}` : 'Web search';
}

function userContent(value: unknown): { text: string; images: Array<{ path: string; name: string }> } {
  if (!Array.isArray(value)) return { text: '', images: [] };
  const text = value.map((entry) => {
    const content = asRecord(entry);
    return content.type === 'text' ? stringValue(content.text) : '';
  }).filter(Boolean).join('\n');
  const images = value.map((entry) => {
    const content = asRecord(entry);
    return content.type === 'localImage' ? stringValue(content.path) : '';
  }).filter(Boolean).map((imagePath) => ({ path: imagePath, name: imageName(imagePath) }));
  return { text, images };
}

function normalizeItem(raw: unknown, turnId: string, completed: boolean): CodexGuiItem | null {
  const item = asRecord(raw);
  const id = stringValue(item.id);
  if (!id) return null;
  const lifecycleStatus: CodexGuiItemStatus = completed ? 'completed' : 'in-progress';

  switch (item.type) {
    case 'userMessage': {
      const content = userContent(item.content);
      return {
        id: nullableString(item.clientId) || id,
        turnId,
        kind: 'user',
        status: lifecycleStatus,
        text: content.text,
        images: content.images,
      };
    }
    case 'agentMessage':
      return {
        id,
        turnId,
        kind: 'assistant',
        status: lifecycleStatus,
        text: stringValue(item.text),
        phase: nullableString(item.phase),
      };
    case 'reasoning':
      return {
        id,
        turnId,
        kind: 'reasoning',
        status: lifecycleStatus,
        summary: Array.isArray(item.summary) ? item.summary.map(stringValue).filter(Boolean).join('\n') : '',
      };
    case 'commandExecution':
      return {
        id,
        turnId,
        kind: 'command',
        status: normalizeStatus(item.status, lifecycleStatus),
        command: stringValue(item.command),
        cwd: stringValue(item.cwd),
        output: nullableString(item.aggregatedOutput) ?? '',
        exitCode: nullableNumber(item.exitCode),
        durationMs: nullableNumber(item.durationMs),
      };
    case 'fileChange':
      return {
        id,
        turnId,
        kind: 'file-change',
        status: normalizeStatus(item.status, lifecycleStatus),
        changes: normalizeChanges(item.changes),
      };
    case 'mcpToolCall': {
      const result = asRecord(item.result);
      const error = asRecord(item.error);
      return {
        id,
        turnId,
        kind: 'mcp',
        status: normalizeStatus(item.status, lifecycleStatus),
        server: stringValue(item.server),
        tool: stringValue(item.tool),
        arguments: item.arguments ?? null,
        output: result.structuredContent ?? result.content ?? null,
        error: nullableString(error.message),
        progress: null,
        durationMs: nullableNumber(item.durationMs),
      };
    }
    case 'dynamicToolCall':
      return {
        id,
        turnId,
        kind: 'tool',
        status: normalizeStatus(item.status, lifecycleStatus),
        label: [stringValue(item.namespace), stringValue(item.tool)].filter(Boolean).join('/') || 'Tool activity',
        details: { contentItems: item.contentItems ?? null, success: item.success ?? null },
      };
    case 'webSearch': {
      const query = stringValue(item.query);
      return {
        id,
        turnId,
        kind: 'tool',
        status: lifecycleStatus,
        label: webSearchLabel(query, item.action),
        details: { query, action: item.action ?? null },
      };
    }
    case 'plan':
      return { id, turnId, kind: 'assistant', status: lifecycleStatus, text: stringValue(item.text), phase: 'plan' };
    default:
      return {
        id,
        turnId,
        kind: 'tool',
        status: lifecycleStatus,
        label: stringValue(item.type) || 'Tool activity',
        details: {},
      };
  }
}

function errorMessage(value: unknown): string | null {
  const direct = nullableString(value);
  if (direct) return direct;
  const record = asRecord(value);
  return nullableString(record.message) ?? nullableString(record.additionalDetails);
}

export function mapNotification(method: string, params: unknown): CodexGuiEvent[] {
  const value = asRecord(params);
  switch (method) {
    case 'thread/started': {
      const threadId = stringValue(asRecord(value.thread).id);
      return threadId ? [{ type: 'thread-ready', threadId }] : [];
    }
    case 'thread/name/updated': {
      const threadId = stringValue(value.threadId);
      const title = stringValue(value.threadName).trim();
      return threadId && title ? [{ type: 'thread-name-updated', threadId, title }] : [];
    }
    case 'turn/started': {
      const turnId = stringValue(asRecord(value.turn).id) || stringValue(value.turnId);
      return turnId ? [{ type: 'turn-started', turnId }] : [];
    }
    case 'turn/completed': {
      const turn = asRecord(value.turn);
      const turnId = stringValue(turn.id) || stringValue(value.turnId);
      return turnId ? [{
        type: 'turn-completed',
        turnId,
        status: normalizeStatus(turn.status, 'completed'),
        error: errorMessage(turn.error),
      }] : [];
    }
    case 'item/started':
    case 'item/completed': {
      const item = normalizeItem(value.item, stringValue(value.turnId), method === 'item/completed');
      return item ? [{ type: 'item-upsert', item }] : [];
    }
    case 'item/agentMessage/delta':
      return [{ type: 'agent-text-delta', turnId: stringValue(value.turnId), itemId: stringValue(value.itemId), delta: stringValue(value.delta) }];
    case 'item/reasoning/summaryTextDelta':
      return [{ type: 'reasoning-delta', turnId: stringValue(value.turnId), itemId: stringValue(value.itemId), delta: stringValue(value.delta) }];
    case 'item/commandExecution/outputDelta':
      return [{ type: 'command-output-delta', itemId: stringValue(value.itemId), delta: stringValue(value.delta) }];
    case 'item/fileChange/patchUpdated':
      return [{ type: 'file-changes-updated', itemId: stringValue(value.itemId), changes: normalizeChanges(value.changes) }];
    case 'item/mcpToolCall/progress':
      return [{ type: 'mcp-progress', itemId: stringValue(value.itemId), message: stringValue(value.message) }];
    case 'serverRequest/resolved':
      return [{ type: 'request-resolved', requestId: String(value.requestId ?? '') }];
    case 'error':
    case 'warning':
    case 'configWarning': {
      const message = errorMessage(value.error) ?? errorMessage(value) ?? 'Codex app-server warning';
      return [{ type: 'warning', message }];
    }
    default:
      return [];
  }
}

function normalizeQuestions(value: unknown): CodexGuiQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const question = asRecord(entry);
    const options = Array.isArray(question.options)
      ? question.options.map((rawOption) => {
          const option = asRecord(rawOption);
          return { label: stringValue(option.label), description: stringValue(option.description) };
        })
      : null;
    return {
      id: stringValue(question.id),
      header: stringValue(question.header),
      question: stringValue(question.question),
      isOther: question.isOther === true,
      isSecret: question.isSecret === true,
      options,
    };
  }).filter((question) => question.id);
}

export function mapServerRequest(id: RpcId, method: string, params: unknown): CodexGuiEvent | null {
  const value = asRecord(params);
  const requestId = String(id);
  switch (method) {
    case 'item/commandExecution/requestApproval':
      return { type: 'request-opened', request: {
        kind: 'command-approval', requestId, itemId: stringValue(value.itemId),
        command: nullableString(value.command), cwd: nullableString(value.cwd), reason: nullableString(value.reason),
      } };
    case 'item/fileChange/requestApproval':
      return { type: 'request-opened', request: {
        kind: 'file-approval', requestId, itemId: stringValue(value.itemId),
        reason: nullableString(value.reason), grantRoot: nullableString(value.grantRoot),
      } };
    case 'item/permissions/requestApproval':
      return { type: 'request-opened', request: {
        kind: 'permission-approval', requestId, itemId: stringValue(value.itemId), cwd: stringValue(value.cwd),
        reason: nullableString(value.reason), permissions: value.permissions ?? {},
      } };
    case 'item/tool/requestUserInput':
      return { type: 'request-opened', request: {
        kind: 'user-input', requestId, itemId: stringValue(value.itemId), questions: normalizeQuestions(value.questions),
      } };
    case 'mcpServer/elicitation/request': {
      const mode = value.mode === 'url' ? 'url' : 'form';
      return { type: 'request-opened', request: {
        kind: 'mcp-elicitation', requestId, serverName: stringValue(value.serverName), mode,
        message: stringValue(value.message), schema: mode === 'form' ? value.requestedSchema ?? {} : null,
        url: mode === 'url' ? nullableString(value.url) : null,
      } };
    }
    default:
      return null;
  }
}

function assertKind(method: string, response: CodexGuiResponse, expected: CodexGuiResponse['kind']): void {
  if (response.kind !== expected) {
    throw new Error(`Response kind ${response.kind} does not match ${method}`);
  }
}

export function buildServerResponse(method: string, rawParams: unknown, response: CodexGuiResponse): unknown {
  const params = asRecord(rawParams);
  switch (method) {
    case 'item/commandExecution/requestApproval':
      assertKind(method, response, 'command-approval');
      return { decision: (response as Extract<CodexGuiResponse, { kind: 'command-approval' }>).decision };
    case 'item/fileChange/requestApproval':
      assertKind(method, response, 'file-approval');
      return { decision: (response as Extract<CodexGuiResponse, { kind: 'file-approval' }>).decision };
    case 'item/permissions/requestApproval': {
      assertKind(method, response, 'permission-approval');
      const permissionResponse = response as Extract<CodexGuiResponse, { kind: 'permission-approval' }>;
      return permissionResponse.decision === 'decline'
        ? { permissions: {}, scope: 'turn' }
        : { permissions: params.permissions ?? {}, scope: permissionResponse.decision };
    }
    case 'item/tool/requestUserInput': {
      assertKind(method, response, 'user-input');
      const inputResponse = response as Extract<CodexGuiResponse, { kind: 'user-input' }>;
      return { answers: Object.fromEntries(
        Object.entries(inputResponse.answers).map(([id, answers]) => [id, { answers }]),
      ) };
    }
    case 'mcpServer/elicitation/request': {
      assertKind(method, response, 'mcp-elicitation');
      const elicitation = response as Extract<CodexGuiResponse, { kind: 'mcp-elicitation' }>;
      return { action: elicitation.action, content: elicitation.action === 'accept' ? elicitation.content : null, _meta: null };
    }
    default:
      throw new Error(`Unsupported app-server request: ${method}`);
  }
}
