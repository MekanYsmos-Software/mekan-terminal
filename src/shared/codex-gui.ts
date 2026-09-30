export type CodexGuiConnectionState = 'starting' | 'ready' | 'running' | 'disconnected';
export type CodexGuiItemStatus = 'in-progress' | 'completed' | 'failed' | 'declined' | 'interrupted';

export interface CodexGuiFileChange {
  path: string;
  kind: string;
  diff: string;
}

export interface CodexGuiImageAttachment {
  path: string;
  name: string;
  previewUrl?: string;
}

export interface CodexGuiReasoningEffort {
  reasoningEffort: string;
  description: string;
}

export interface CodexGuiServiceTier {
  id: string;
  name: string;
  description: string;
}

export interface CodexGuiModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts: CodexGuiReasoningEffort[];
  defaultReasoningEffort: string;
  supportsPersonality: boolean;
  serviceTiers: CodexGuiServiceTier[];
  defaultServiceTier: string | null;
  isDefault: boolean;
}

export interface CodexGuiPermissionProfile {
  id: string;
  description: string | null;
  allowed: boolean;
}

export interface CodexGuiCollaborationMode {
  name: string;
  mode: 'default' | 'plan';
  model: string | null;
  reasoningEffort: string | null;
}

export interface CodexGuiControls {
  model: string;
  effort: string | null;
  permission: string | null;
  approvalPolicy: unknown;
  sandbox: string;
  collaborationMode: 'default' | 'plan';
  personality: 'none' | 'friendly' | 'pragmatic' | null;
  serviceTier: string | null;
  models: CodexGuiModel[];
  permissions: CodexGuiPermissionProfile[];
  collaborationModes: CodexGuiCollaborationMode[];
}

export interface CodexGuiSettingsPatch {
  model?: string;
  effort?: string;
  permission?: string;
  collaborationMode?: 'default' | 'plan';
  personality?: 'none' | 'friendly' | 'pragmatic';
  serviceTier?: string | null;
}

export type CodexGuiAction = 'compact' | 'review';

export interface CodexGuiStatus {
  threadId: string;
  activeTurnId: string | null;
  model: string;
  effort: string | null;
  permission: string | null;
  collaborationMode: 'default' | 'plan';
  personality: 'none' | 'friendly' | 'pragmatic' | null;
  serviceTier: string | null;
}

interface CodexGuiBaseItem {
  id: string;
  turnId: string;
  status: CodexGuiItemStatus;
}

export type CodexGuiItem =
  | (CodexGuiBaseItem & { kind: 'user'; text: string; images: CodexGuiImageAttachment[] })
  | (CodexGuiBaseItem & { kind: 'assistant'; text: string; phase: string | null })
  | (CodexGuiBaseItem & { kind: 'reasoning'; summary: string })
  | (CodexGuiBaseItem & {
      kind: 'command';
      command: string;
      cwd: string;
      output: string;
      exitCode: number | null;
      durationMs: number | null;
    })
  | (CodexGuiBaseItem & { kind: 'file-change'; changes: CodexGuiFileChange[] })
  | (CodexGuiBaseItem & {
      kind: 'mcp';
      server: string;
      tool: string;
      arguments: unknown;
      output: unknown;
      error: string | null;
      progress: string | null;
      durationMs: number | null;
    })
  | (CodexGuiBaseItem & { kind: 'tool'; label: string; details: unknown });

export interface CodexGuiQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: Array<{ label: string; description: string }> | null;
}

export type CodexGuiRequest =
  | { kind: 'command-approval'; requestId: string; itemId: string; command: string | null; cwd: string | null; reason: string | null }
  | { kind: 'file-approval'; requestId: string; itemId: string; reason: string | null; grantRoot: string | null }
  | { kind: 'permission-approval'; requestId: string; itemId: string; cwd: string; reason: string | null; permissions: unknown }
  | { kind: 'user-input'; requestId: string; itemId: string; questions: CodexGuiQuestion[] }
  | { kind: 'mcp-elicitation'; requestId: string; serverName: string; mode: 'form' | 'url'; message: string; schema: unknown; url: string | null };

export type CodexGuiStoredRequest = CodexGuiRequest & { resolved: boolean };

export type CodexGuiResponse =
  | { kind: 'command-approval'; requestId: string; decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel' }
  | { kind: 'file-approval'; requestId: string; decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel' }
  | { kind: 'permission-approval'; requestId: string; decision: 'turn' | 'session' | 'decline' }
  | { kind: 'user-input'; requestId: string; answers: Record<string, string[]> }
  | { kind: 'mcp-elicitation'; requestId: string; action: 'accept' | 'decline' | 'cancel'; content: unknown };

export type CodexGuiEvent =
  | { type: 'hydrate'; events: CodexGuiEvent[] }
  | { type: 'reset' }
  | { type: 'connection'; state: CodexGuiConnectionState; message?: string }
  | { type: 'thread-ready'; threadId: string }
  | { type: 'thread-name-updated'; threadId: string; title: string }
  | { type: 'turn-started'; turnId: string }
  | { type: 'turn-completed'; turnId: string; status: CodexGuiItemStatus; error: string | null }
  | { type: 'item-upsert'; item: CodexGuiItem }
  | { type: 'agent-text-delta'; turnId: string; itemId: string; delta: string }
  | { type: 'reasoning-delta'; turnId: string; itemId: string; delta: string }
  | { type: 'command-output-delta'; itemId: string; delta: string }
  | { type: 'file-changes-updated'; itemId: string; changes: CodexGuiFileChange[] }
  | { type: 'mcp-progress'; itemId: string; message: string }
  | { type: 'request-opened'; request: CodexGuiRequest }
  | { type: 'request-resolved'; requestId: string }
  | { type: 'controls-updated'; controls: CodexGuiControls }
  | { type: 'warning'; message: string };

export interface CodexGuiSessionState {
  connection: CodexGuiConnectionState;
  threadId: string | null;
  title: string | null;
  activeTurnId: string | null;
  timelineOrder: Array<{ kind: 'item' | 'request'; id: string }>;
  items: Record<string, CodexGuiItem>;
  requests: Record<string, CodexGuiStoredRequest>;
  controls: CodexGuiControls | null;
  error: string | null;
  notice: string | null;
}
