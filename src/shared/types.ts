import type {
  CodexGuiAction,
  CodexGuiEvent,
  CodexGuiImageAttachment,
  CodexGuiResponse,
  CodexGuiSettingsPatch,
  CodexGuiStatus,
} from './codex-gui';

export interface ProjectGroup {
  id: string;
  name: string;
  collapsed: boolean;
  order: number;
}

export const DEFAULT_GROUP_ID = '__general__';

export interface Project {
  id: string;
  name: string;
  path: string;
  order: number;
  groupId: string;
  serverCommand?: string;
  logo?: string;
  worktreeBasePath?: string;
}

export type TerminalStatus = 'running' | 'exited';
export type ShellType = 'pwsh' | 'cmd' | 'wsl' | 'claude' | 'codex' | 'codex-gui';

export function isRichChatShell(shell: ShellType | undefined): boolean {
  return shell === 'claude' || shell === 'codex-gui';
}

export interface TerminalInstance {
  id: string;
  projectId: string;
  status: TerminalStatus;
  exitCode: number | null;
  cwd: string;
  shell: ShellType;
  isServer: boolean;
  name: string;
  /** 'user' means the name was typed by the user and is never overridden. */
  nameSource: 'auto' | 'user';
  createdAt: number;
  busy: boolean;
  waiting: boolean;
  claudeContext?: number;
  claudeTitle?: string;
  claudeStatus?: ClaudeStatus;
  claudeSessionId?: string;
  codexTitle?: string;
  codexStatus?: CodexStatus;
  codexSessionId?: string;
}

export interface TerminalConfig {
  shell: ShellType;
  cwd: string;
  name: string;
  isServer: boolean;
  nameSource?: 'auto' | 'user';
  createdAt?: number;
}

/**
 * A terminal handed from one window to another. Carries the display metadata
 * that only the sending renderer knows, keyed by the live PTY id so the
 * receiving window adopts the running process instead of spawning a new one.
 */
export interface TerminalSnapshot {
  id: string;
  projectId: string;
  status: TerminalStatus;
  exitCode: number | null;
  cwd: string;
  shell: ShellType;
  isServer: boolean;
  name: string;
  nameSource: 'auto' | 'user';
  createdAt: number;
}

/** Ownership snapshot pushed to every window whenever it changes. */
export interface WindowOwnership {
  selfWindowId: number;
  mainWindowId: number | null;
  /** projectId → owning windowId. A project absent here belongs to the main window. */
  owners: Record<string, number>;
}

/** What a window receives when a project is handed to it. */
export interface AdoptPayload {
  projectId: string;
  terminals: TerminalSnapshot[];
}

/** Tab label: a user-typed name always wins over agent session titles. */
export function terminalDisplayName(t: TerminalInstance, liveAgentTitle?: string | null): string {
  if (t.nameSource === 'user') return t.name;
  return liveAgentTitle ?? t.claudeTitle ?? t.codexTitle ?? t.name;
}

export interface ClaudeMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolUse?: ToolUseEntry[];
  timestamp: string;
  partial?: boolean;
}

export interface ToolUseEntry {
  tool: string;
  summary: string;
  input: Record<string, unknown>;
  output?: string;
}

export interface ClaudeChatSession {
  sessionId: string;
  messages: ClaudeMessage[];
  createdAt: string;
  lastMessageAt: string;
}

export type ClaudeStreamEvent =
  | { type: 'init'; sessionId: string; tools: string[] }
  | { type: 'text'; text: string; partial: boolean }
  | { type: 'tool_use'; tool: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool: string; output: string }
  | { type: 'done'; cost?: number; duration?: number }
  | { type: 'error'; message: string };

export interface ProjectLayout {
  projectId: string;
  terminals: TerminalConfig[];
}

export interface GitBranch {
  name: string;
  current: boolean;
  lastCommitMessage: string;
  aheadBehind: { ahead: number; behind: number } | null;
  worktreePath: string | null;
}

export interface GitWorktree {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
}

export interface GitCommit {
  hash: string;
  message: string;
  author: string;
  relativeDate: string;
}

export interface GitPullRequest {
  number: number;
  title: string;
  author: string;
  url: string;
  state: string;
  draft: boolean;
}

export type TaskStatus = 'todo' | 'ongoing' | 'done';

export interface ProjectTask {
  id: string;
  title: string;
  status: TaskStatus;
  dueDate: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface DirEntry {
  name: string;
  type: 'file' | 'directory';
}

export interface ClaudeUsageData {
  fiveHour: { utilization: number; resetsAt: string | null };
  sevenDay: { utilization: number; resetsAt: string | null };
  extraUsage: {
    enabled: boolean;
    usedCredits: number | null;
    monthlyLimit: number | null;
    utilization: number;
  };
  model: string | null;
  fetchedAt: number;
}

export type PasteResult =
  | { kind: 'text'; text: string }
  | { kind: 'image'; text: string }
  | null;

/** Streamed from the native speech-to-text helper to the renderer. */
export type SpeechEvent =
  | { type: 'result'; text: string }
  | { type: 'hypothesis'; text: string }
  | { type: 'listening' }
  /** No audio ever reached the recognizer — usually antivirus mic blocking. */
  | { type: 'no-audio' }
  | { type: 'error'; message: string }
  | { type: 'stopped' };

export interface IpcApi {
  project: {
    list(): Promise<Project[]>;
    add(folderPath: string, name: string): Promise<Project>;
    remove(id: string): Promise<void>;
    rename(id: string, name: string): Promise<void>;
    reorder(ids: string[]): Promise<void>;
    setServerCommand(id: string, command: string): Promise<void>;
    setWorktreeBase(id: string, basePath: string): Promise<void>;
    selectFolder(): Promise<string | null>;
    setLogo(id: string): Promise<string | null>;
    clearLogo(id: string): Promise<void>;
    moveToGroup(id: string, groupId: string): Promise<void>;
  };
  group: {
    list(): Promise<ProjectGroup[]>;
    create(name: string): Promise<ProjectGroup>;
    remove(id: string): Promise<void>;
    rename(id: string, name: string): Promise<void>;
    reorder(ids: string[]): Promise<void>;
    toggleCollapse(id: string): Promise<void>;
  };
  terminal: {
    spawn(projectId: string, cwd: string, shellType?: ShellType): Promise<string>;
    getAvailableShells(): Promise<ShellType[]>;
    write(terminalId: string, data: string): void;
    resize(terminalId: string, cols: number, rows: number): void;
    kill(terminalId: string): void;
    restart(terminalId: string): Promise<string | null>;
    attach(terminalId: string): void;
    pasteImage(terminalId: string): Promise<PasteResult>;
    onData(terminalId: string, callback: (data: string) => void): () => void;
    onReplay(terminalId: string, callback: (data: string) => void): () => void;
    onStatus(terminalId: string, callback: (status: TerminalStatus, exitCode: number | null) => void): () => void;
  };
  git: {
    branches(projectPath: string): Promise<GitBranch[]>;
    worktrees(projectPath: string): Promise<GitWorktree[]>;
    commits(projectPath: string, count: number): Promise<GitCommit[]>;
    isDirty(projectPath: string): Promise<boolean>;
    pullRequests(projectPath: string): Promise<GitPullRequest[]>;
    worktreeAdd(projectPath: string, path: string, branch: string, createBranch: boolean): Promise<void>;
    worktreeRemove(projectPath: string, worktreePath: string, deleteLocal?: string, deleteRemote?: string): Promise<void>;
    getUser(projectPath: string): Promise<{ name: string; email: string }>;
    setUser(projectPath: string, name: string, email: string): Promise<void>;
  };
  claudeSessions: {
    onUpdate(callback: (sessions: ClaudeSession[]) => void): () => void;
  };
  codexSessions: {
    onUpdate(callback: (sessions: CodexSession[]) => void): () => void;
  };
  codexGui: {
    spawn(projectId: string, cwd: string): Promise<string>;
    send(paneId: string, text: string, clientMessageId: string, images: CodexGuiImageAttachment[]): Promise<void>;
    pasteImage(paneId: string): Promise<CodexGuiImageAttachment | null>;
    updateSettings(paneId: string, patch: CodexGuiSettingsPatch): Promise<void>;
    runAction(paneId: string, action: CodexGuiAction): Promise<void>;
    status(paneId: string): Promise<CodexGuiStatus>;
    interrupt(paneId: string): Promise<void>;
    respond(paneId: string, response: CodexGuiResponse): Promise<void>;
    restart(paneId: string): Promise<void>;
    kill(paneId: string): void;
    attach(paneId: string): Promise<boolean>;
    onEvent(paneId: string, callback: (event: CodexGuiEvent) => void): () => void;
  };
  layout: {
    load(projectId: string): Promise<ProjectLayout | null>;
    save(layout: ProjectLayout): Promise<void>;
  };
  tasks: {
    list(projectId: string): Promise<ProjectTask[]>;
    save(projectId: string, tasks: ProjectTask[]): Promise<void>;
  };
  fs: {
    readdir(dirPath: string): Promise<DirEntry[]>;
    readFile(filePath: string): Promise<string>;
    writeFile(filePath: string, content: string): Promise<void>;
  };
  shell: {
    openExternal(url: string): Promise<void>;
  };
  claude: {
    spawn(projectId: string, cwd: string, sessionId?: string): Promise<string>;
    send(terminalId: string, message: string): void;
    abort(terminalId: string): void;
    kill(terminalId: string): void;
    attach(terminalId: string): void;
    onEvent(terminalId: string, callback: (event: ClaudeStreamEvent) => void): () => void;
    loadSession(projectId: string, terminalId: string): Promise<ClaudeChatSession | null>;
    saveSession(projectId: string, terminalId: string, session: ClaudeChatSession): Promise<void>;
  };
  utils: {
    getPathForFile(file: File): string;
    /** Windows build number (e.g. 26200), or null off Windows. Lets xterm pick the right ConPTY reflow logic. */
    windowsBuild: number | null;
  };
  window: {
    minimize(): void;
    maximize(): void;
    close(): void;
    onMaximizedChange(callback: (maximized: boolean) => void): () => void;
    openProject(projectId: string, terminals: TerminalSnapshot[]): Promise<boolean>;
    transferProject(projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]): Promise<boolean>;
    claimProject(projectId: string): Promise<boolean>;
    requestAdopt(): Promise<AdoptPayload | null>;
    reportSnapshot(projectId: string, terminals: TerminalSnapshot[]): void;
    ownership(): Promise<WindowOwnership>;
    onOwnershipChanged(callback: (state: WindowOwnership) => void): () => void;
    onAdoptAvailable(callback: (projectId: string) => void): () => void;
  };
  updater: {
    onUpdateAvailable(callback: (version: string) => void): () => void;
    onUpdateDownloaded(callback: (version: string) => void): () => void;
    install(): void;
  };
  claudeUsage: {
    fetch(): Promise<ClaudeUsageData | null>;
  };
  speech: {
    /** Spawns the native recognizer. Resolves false if the helper is missing. */
    start(): Promise<boolean>;
    stop(): void;
    onEvent(callback: (event: SpeechEvent) => void): () => void;
  };
}

export type ClaudeStatus = 'idle' | 'busy' | 'waiting' | 'shell';

export type CodexStatus = 'idle' | 'active' | 'waiting-on-approval' | 'waiting-on-user' | 'error';

export type CodexThreadStatus =
  | { type: 'notLoaded' }
  | { type: 'idle' }
  | { type: 'systemError' }
  | { type: 'active'; activeFlags: Array<'waitingOnApproval' | 'waitingOnUserInput'> };

export interface CodexSession {
  threadId: string;
  sessionId: string;
  cwd: string;
  status: CodexStatus;
  title: string | null;
  updatedAt: number;
}

export interface ClaudeSession {
  sessionId: string;
  pid: number;
  cwd: string;
  status: ClaudeStatus;
  kind: string;
  startedAt: number;
  /** Resolved from the transcript only when several sessions share a cwd. */
  aiTitle: string | null;
}
