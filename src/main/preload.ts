import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { IpcApi, TerminalStatus, ProjectTask, DirEntry, ClaudeStreamEvent, ClaudeUsageData, ClaudeSession, CodexSession, TerminalSnapshot, WindowOwnership, AdoptPayload, SpeechEvent } from '@shared/types';
import type { CodexGuiEvent, CodexGuiResponse } from '@shared/codex-gui';

const api: IpcApi = {
  project: {
    list: () => ipcRenderer.invoke('project:list'),
    add: (folderPath, name) => ipcRenderer.invoke('project:add', folderPath, name),
    remove: (id) => ipcRenderer.invoke('project:remove', id),
    rename: (id, name) => ipcRenderer.invoke('project:rename', id, name),
    reorder: (ids) => ipcRenderer.invoke('project:reorder', ids),
    setServerCommand: (id, command) => ipcRenderer.invoke('project:set-server-command', id, command),
    setWorktreeBase: (id, basePath) => ipcRenderer.invoke('project:set-worktree-base', id, basePath),
    selectFolder: () => ipcRenderer.invoke('project:select-folder'),
    setLogo: (id: string) => ipcRenderer.invoke('project:set-logo', id),
    clearLogo: (id: string) => ipcRenderer.invoke('project:clear-logo', id),
    moveToGroup: (id: string, groupId: string) => ipcRenderer.invoke('project:move-to-group', id, groupId),
  },
  group: {
    list: () => ipcRenderer.invoke('group:list'),
    create: (name: string) => ipcRenderer.invoke('group:create', name),
    remove: (id: string) => ipcRenderer.invoke('group:remove', id),
    rename: (id: string, name: string) => ipcRenderer.invoke('group:rename', id, name),
    reorder: (ids: string[]) => ipcRenderer.invoke('group:reorder', ids),
    toggleCollapse: (id: string) => ipcRenderer.invoke('group:toggle-collapse', id),
  },
  terminal: {
    spawn: (projectId: string, cwd: string, shellType?: string) => ipcRenderer.invoke('pty:spawn', projectId, cwd, shellType),
    getAvailableShells: () => ipcRenderer.invoke('pty:available-shells'),
    write: (terminalId, data) => ipcRenderer.send('pty:write', terminalId, data),
    resize: (terminalId, cols, rows) => ipcRenderer.send('pty:resize', terminalId, cols, rows),
    kill: (terminalId) => ipcRenderer.send('pty:kill', terminalId),
    restart: (terminalId) => ipcRenderer.invoke('pty:restart', terminalId),
    attach: (terminalId: string) => ipcRenderer.send('pty:attach', terminalId),
    pasteImage: (terminalId) => ipcRenderer.invoke('clipboard:paste-image', terminalId),
    onData: (terminalId, callback) => {
      const channel = `pty:data:${terminalId}`;
      const listener = (_event: Electron.IpcRendererEvent, data: string) => callback(data);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
    onReplay: (terminalId: string, callback: (data: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: string) => callback(data);
      ipcRenderer.on(`pty:replay:${terminalId}`, listener);
      return () => ipcRenderer.removeListener(`pty:replay:${terminalId}`, listener);
    },
    onStatus: (terminalId, callback) => {
      const channel = `pty:status:${terminalId}`;
      const listener = (_event: Electron.IpcRendererEvent, status: TerminalStatus, exitCode: number | null) =>
        callback(status, exitCode);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
  },
  claudeSessions: {
    onUpdate: (callback: (sessions: ClaudeSession[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, sessions: ClaudeSession[]) =>
        callback(sessions);
      ipcRenderer.on('claude-sessions:update', listener);
      return () => ipcRenderer.removeListener('claude-sessions:update', listener);
    },
  },
  codexSessions: {
    onUpdate: (callback: (sessions: CodexSession[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, sessions: CodexSession[]) =>
        callback(sessions);
      ipcRenderer.on('codex-sessions:update', listener);
      return () => ipcRenderer.removeListener('codex-sessions:update', listener);
    },
  },
  codexGui: {
    spawn: (projectId, cwd) => ipcRenderer.invoke('codex-gui:spawn', projectId, cwd),
    send: (paneId, text, clientMessageId, images) =>
      ipcRenderer.invoke('codex-gui:send', paneId, text, clientMessageId, images),
    pasteImage: (paneId) => ipcRenderer.invoke('codex-gui:paste-image', paneId),
    updateSettings: (paneId, patch) => ipcRenderer.invoke('codex-gui:update-settings', paneId, patch),
    runAction: (paneId, action) => ipcRenderer.invoke('codex-gui:run-action', paneId, action),
    status: (paneId) => ipcRenderer.invoke('codex-gui:status', paneId),
    interrupt: (paneId) => ipcRenderer.invoke('codex-gui:interrupt', paneId),
    respond: (paneId, response: CodexGuiResponse) =>
      ipcRenderer.invoke('codex-gui:respond', paneId, response),
    restart: (paneId) => ipcRenderer.invoke('codex-gui:restart', paneId),
    kill: (paneId) => ipcRenderer.send('codex-gui:kill', paneId),
    attach: (paneId) => ipcRenderer.invoke('codex-gui:attach', paneId),
    onEvent: (paneId, callback: (event: CodexGuiEvent) => void) => {
      const channel = `codex-gui:event:${paneId}`;
      const listener = (_event: Electron.IpcRendererEvent, data: CodexGuiEvent) => callback(data);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
  },
  git: {
    branches: (projectPath) => ipcRenderer.invoke('git:branches', projectPath),
    worktrees: (projectPath) => ipcRenderer.invoke('git:worktrees', projectPath),
    commits: (projectPath, count) => ipcRenderer.invoke('git:commits', projectPath, count),
    isDirty: (projectPath) => ipcRenderer.invoke('git:is-dirty', projectPath),
    pullRequests: (projectPath) => ipcRenderer.invoke('git:pull-requests', projectPath),
    worktreeAdd: (projectPath, path, branch, createBranch) =>
      ipcRenderer.invoke('git:worktree-add', projectPath, path, branch, createBranch),
    worktreeRemove: (projectPath, worktreePath, deleteLocal?, deleteRemote?) =>
      ipcRenderer.invoke('git:worktree-remove', projectPath, worktreePath, deleteLocal, deleteRemote),
    getUser: (projectPath) => ipcRenderer.invoke('git:get-user', projectPath),
    setUser: (projectPath, name, email) => ipcRenderer.invoke('git:set-user', projectPath, name, email),
  },
  layout: {
    load: (projectId) => ipcRenderer.invoke('layout:load', projectId),
    save: (layout) => ipcRenderer.invoke('layout:save', layout),
  },
  tasks: {
    list: (projectId: string) => ipcRenderer.invoke('tasks:list', projectId),
    save: (projectId: string, tasks: ProjectTask[]) => ipcRenderer.invoke('tasks:save', projectId, tasks),
  },
  fs: {
    readdir: (dirPath: string): Promise<DirEntry[]> => ipcRenderer.invoke('fs:readdir', dirPath),
    readFile: (filePath: string): Promise<string> => ipcRenderer.invoke('fs:read-file', filePath),
    writeFile: (filePath: string, content: string): Promise<void> => ipcRenderer.invoke('fs:write-file', filePath, content),
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  },
  claude: {
    spawn: (projectId: string, cwd: string, sessionId?: string) =>
      ipcRenderer.invoke('claude:spawn', projectId, cwd, sessionId),
    send: (terminalId: string, message: string) =>
      ipcRenderer.send('claude:send', terminalId, message),
    abort: (terminalId: string) =>
      ipcRenderer.send('claude:abort', terminalId),
    kill: (terminalId: string) =>
      ipcRenderer.send('claude:kill', terminalId),
    attach: (terminalId: string) => ipcRenderer.send('claude:attach', terminalId),
    onEvent: (terminalId: string, callback: (event: ClaudeStreamEvent) => void) => {
      const channel = `claude:event:${terminalId}`;
      const listener = (_event: Electron.IpcRendererEvent, data: ClaudeStreamEvent) =>
        callback(data);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
    loadSession: (projectId: string, terminalId: string) =>
      ipcRenderer.invoke('claude:session:load', projectId, terminalId),
    saveSession: (projectId: string, terminalId: string, session: unknown) =>
      ipcRenderer.invoke('claude:session:save', projectId, terminalId, session),
  },
  utils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    windowsBuild: (() => {
      if (process.platform !== 'win32') return null;
      // e.g. "10.0.26200" -> 26200
      const match = /\.(\d+)$/.exec(process.getSystemVersion());
      return match ? Number(match[1]) : null;
    })(),
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
      ipcRenderer.on('window:maximized-change', listener);
      return () => ipcRenderer.removeListener('window:maximized-change', listener);
    },
    openProject: (projectId: string, terminals: TerminalSnapshot[]) =>
      ipcRenderer.invoke('window:open-project', projectId, terminals),
    transferProject: (projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]) =>
      ipcRenderer.invoke('window:transfer-project', projectId, targetWindowId, terminals),
    claimProject: (projectId: string) => ipcRenderer.invoke('window:claim-project', projectId),
    requestAdopt: (): Promise<AdoptPayload | null> => ipcRenderer.invoke('window:request-adopt'),
    reportSnapshot: (projectId: string, terminals: TerminalSnapshot[]) =>
      ipcRenderer.send('window:report-snapshot', projectId, terminals),
    ownership: () => ipcRenderer.invoke('window:ownership'),
    onOwnershipChanged: (callback: (state: WindowOwnership) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: WindowOwnership) => callback(state);
      ipcRenderer.on('window:ownership-changed', listener);
      return () => ipcRenderer.removeListener('window:ownership-changed', listener);
    },
    onAdoptAvailable: (callback: (projectId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, projectId: string) => callback(projectId);
      ipcRenderer.on('window:adopt-available', listener);
      return () => ipcRenderer.removeListener('window:adopt-available', listener);
    },
  },
  updater: {
    onUpdateAvailable: (callback: (version: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, version: string) => callback(version);
      ipcRenderer.on('updater:available', listener);
      return () => ipcRenderer.removeListener('updater:available', listener);
    },
    onUpdateDownloaded: (callback: (version: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, version: string) => callback(version);
      ipcRenderer.on('updater:downloaded', listener);
      return () => ipcRenderer.removeListener('updater:downloaded', listener);
    },
    install: () => ipcRenderer.send('updater:install'),
  },
  claudeUsage: {
    fetch: (): Promise<ClaudeUsageData | null> => ipcRenderer.invoke('claude-usage:fetch'),
  },
  speech: {
    start: (): Promise<boolean> => ipcRenderer.invoke('speech:start'),
    stop: () => ipcRenderer.send('speech:stop'),
    onEvent: (callback: (event: SpeechEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: SpeechEvent) => callback(data);
      ipcRenderer.on('speech:event', listener);
      return () => ipcRenderer.removeListener('speech:event', listener);
    },
  },
};

contextBridge.exposeInMainWorld('mekan', api);
