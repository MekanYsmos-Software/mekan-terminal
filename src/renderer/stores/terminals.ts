import { create } from 'zustand';
import type { TerminalInstance, ShellType, TerminalConfig, ClaudeSession } from '@shared/types';
import { correlateSessions, type CorrelationTarget } from '@shared/claude-correlate';
import { useProjectsStore } from './projects';
import { destroyTerminal } from './terminal-monitor';

const EMPTY: TerminalInstance[] = [];

function saveLayout(projectId: string, terminals: TerminalInstance[]) {
  const configs: TerminalConfig[] = terminals.map((t) => ({
    shell: t.shell,
    cwd: t.cwd,
    name: t.name,
    isServer: t.isServer,
    nameSource: t.nameSource,
    createdAt: t.createdAt,
  }));
  window.mekan.layout.save({ projectId, terminals: configs });
}

const AUTO_NAME_RE = /^(PS|WSL|CMD|Claude|Server) \d+$/;

/**
 * Layouts saved before this feature have no nameSource. A name matching the
 * generated pattern is treated as auto; anything else is assumed to be the
 * user's, so a real custom name is never overwritten by a session title.
 */
function inferNameSource(cfg: TerminalConfig): 'auto' | 'user' {
  if (cfg.nameSource) return cfg.nameSource;
  return AUTO_NAME_RE.test(cfg.name) ? 'auto' : 'user';
}

/**
 * A terminal in a background project going quiet is what the window flash
 * reports. Shared by the byte heuristic and by Claude-driven transitions.
 */
function notifyBusyFinished(
  projectId: string,
  set: (partial: (s: TerminalsState) => Partial<TerminalsState>) => void,
) {
  if (useProjectsStore.getState().activeProjectId === projectId) return;
  window.mekan.window.flashIfBlurred();
  set((s) => ({ notifiedProjectIds: { ...s.notifiedProjectIds, [projectId]: true } }));
}

interface TerminalsState {
  terminals: Record<string, TerminalInstance[]>;
  savedCounts: Record<string, number>;
  availableShells: ShellType[];
  notifiedProjectIds: Record<string, boolean>;

  loadShells(): Promise<void>;
  loadSavedCounts(projectIds: string[]): Promise<void>;
  spawnTerminal(projectId: string, cwd: string, shellType?: ShellType, isServer?: boolean, serverName?: string): Promise<string>;
  restoreTerminals(projectId: string): Promise<void>;
  removeTerminal(projectId: string, terminalId: string): void;
  restartTerminal(projectId: string, terminalId: string): Promise<void>;
  renameTerminal(projectId: string, terminalId: string, name: string): void;
  reorderTerminals(projectId: string, fromIndex: number, toIndex: number): void;
  updateStatus(projectId: string, terminalId: string, status: TerminalInstance['status'], exitCode: number | null): void;
  setBusy(projectId: string, terminalId: string, busy: boolean): void;
  setWaiting(projectId: string, terminalId: string, waiting: boolean): void;
  setClaudeContext(projectId: string, terminalId: string, percent: number): void;
  setClaudeTitle(projectId: string, terminalId: string, title: string): void;
  applyClaudeSessions(sessions: ClaudeSession[]): void;
  clearNotification(projectId: string): void;
  getTerminals(projectId: string): TerminalInstance[];
  getServerTerminal(projectId: string): TerminalInstance | undefined;
  getServerTerminals(projectId: string): TerminalInstance[];
}

export const useTerminalsStore = create<TerminalsState>((set, get) => ({
  terminals: {},
  savedCounts: {},
  availableShells: [],
  notifiedProjectIds: {},

  async loadShells() {
    const shells = await window.mekan.terminal.getAvailableShells();
    // Only offer PowerShell and WSL in the terminal picker.
    set({ availableShells: shells.filter((s) => s === 'pwsh' || s === 'wsl') });
  },

  async loadSavedCounts(projectIds) {
    const counts: Record<string, number> = {};
    await Promise.all(
      projectIds.map(async (id) => {
        const layout = await window.mekan.layout.load(id);
        if (layout?.terminals) {
          const nonServer = layout.terminals.filter((t: { isServer?: boolean }) => !t.isServer);
          counts[id] = nonServer.length;
        }
      })
    );
    set({ savedCounts: counts });
  },

  async spawnTerminal(projectId, cwd, shellType?, isServer = false, serverName?) {
    const current = get().terminals[projectId] || EMPTY;
    if (!isServer && current.filter((t) => !t.isServer).length >= 6) return '';
    if (isServer && current.some((t) => t.isServer && t.cwd === cwd)) return '';
    const shell = shellType || get().availableShells[0] || 'cmd';
    let id: string;
    if (shell === 'claude') {
      id = await window.mekan.claude.spawn(projectId, cwd);
    } else {
      id = await window.mekan.terminal.spawn(projectId, cwd, shell);
    }
    const shellLabel = shell === 'pwsh' ? 'PS' : shell === 'wsl' ? 'WSL' : shell === 'claude' ? 'Claude' : 'CMD';
    let name: string;
    if (isServer && serverName) {
      name = serverName;
    } else if (isServer) {
      const serverCount = current.filter((t) => t.isServer).length;
      name = `Server ${serverCount + 1}`;
    } else {
      const nonServerCount = current.filter((t) => !t.isServer).length;
      name = `${shellLabel} ${nonServerCount + 1}`;
    }
    const instance: TerminalInstance = {
      id,
      projectId,
      status: 'running',
      exitCode: null,
      cwd,
      shell,
      isServer,
      name,
      nameSource: 'auto',
      createdAt: Date.now(),
      busy: false,
      waiting: false,
    };
    const updated = [...(current), instance];
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    saveLayout(projectId, updated);
    return id;
  },

  async restoreTerminals(projectId) {
    const existing = get().terminals[projectId];
    if (existing && existing.length > 0) return;
    const layout = await window.mekan.layout.load(projectId);
    if (!layout || !layout.terminals || layout.terminals.length === 0) return;
    for (const cfg of layout.terminals) {
      if (cfg.isServer) continue;
      await get().spawnTerminal(projectId, cfg.cwd, cfg.shell);
      const terms = get().terminals[projectId] || [];
      const last = terms[terms.length - 1];
      if (!last) continue;
      const restored = (get().terminals[projectId] || []).map((t) =>
        t.id === last.id
          ? {
              ...t,
              name: cfg.name || t.name,
              nameSource: inferNameSource(cfg),
              createdAt: cfg.createdAt ?? 0,
            }
          : t,
      );
      set((s) => ({ terminals: { ...s.terminals, [projectId]: restored } }));
    }
  },

  removeTerminal(projectId, terminalId) {
    destroyTerminal(terminalId);
    const terminal = (get().terminals[projectId] || []).find((t) => t.id === terminalId);
    if (terminal?.shell === 'claude') {
      window.mekan.claude.kill(terminalId);
    } else {
      window.mekan.terminal.kill(terminalId);
    }
    const updated = (get().terminals[projectId] || []).filter((t) => t.id !== terminalId);
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    saveLayout(projectId, updated);
  },

  async restartTerminal(projectId, terminalId) {
    const old = (get().terminals[projectId] || []).find((t) => t.id === terminalId);
    if (!old) return;
    destroyTerminal(terminalId);
    const newId = await window.mekan.terminal.restart(terminalId);
    if (!newId) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: (s.terminals[projectId] || []).map((t) =>
          t.id === terminalId ? { ...t, id: newId, status: 'running' as const, exitCode: null, busy: false, waiting: false } : t
        ),
      },
    }));
  },

  renameTerminal(projectId, terminalId, name) {
    const updated = (get().terminals[projectId] || []).map((t) =>
      t.id === terminalId ? { ...t, name, nameSource: 'user' as const } : t
    );
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    saveLayout(projectId, updated);
  },

  reorderTerminals(projectId, fromIndex, toIndex) {
    const all = [...(get().terminals[projectId] || [])];
    const nonServer = all.filter((t) => !t.isServer);
    const servers = all.filter((t) => t.isServer);
    const [moved] = nonServer.splice(fromIndex, 1);
    nonServer.splice(toIndex, 0, moved);
    const updated = [...servers, ...nonServer];
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    saveLayout(projectId, updated);
  },

  updateStatus(projectId, terminalId, status, exitCode) {
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: (s.terminals[projectId] || []).map((t) =>
          t.id === terminalId ? { ...t, status, exitCode } : t
        ),
      },
    }));
  },

  setBusy(projectId, terminalId, busy) {
    const terminals = get().terminals[projectId] || [];
    const terminal = terminals.find((t) => t.id === terminalId);
    if (!terminal || terminal.busy === busy) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: (s.terminals[projectId] || []).map((t) =>
          t.id === terminalId ? { ...t, busy } : t
        ),
      },
    }));
    if (!busy && terminal.busy && !terminal.isServer) {
      notifyBusyFinished(projectId, set);
    }
  },

  setWaiting(projectId, terminalId, waiting) {
    const terminals = get().terminals[projectId] || [];
    const terminal = terminals.find((t) => t.id === terminalId);
    if (!terminal || terminal.waiting === waiting) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: (s.terminals[projectId] || []).map((t) =>
          t.id === terminalId ? { ...t, waiting } : t
        ),
      },
    }));
  },

  setClaudeContext(projectId, terminalId, percent) {
    const terminals = get().terminals[projectId] || [];
    const terminal = terminals.find((t) => t.id === terminalId);
    if (!terminal || terminal.claudeContext === percent) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: (s.terminals[projectId] || []).map((t) =>
          t.id === terminalId ? { ...t, claudeContext: percent } : t
        ),
      },
    }));
  },

  setClaudeTitle(projectId, terminalId, title) {
    const current = get().terminals[projectId] || [];
    if (!current.some((t) => t.id === terminalId && t.claudeTitle !== title)) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: current.map((t) =>
          t.id === terminalId ? { ...t, claudeTitle: title } : t
        ),
      },
    }));
  },

  applyClaudeSessions(sessions) {
    const all = get().terminals;
    // Correlate against every terminal at once, not per project: two projects
    // pointing at the same cwd must contend for a session rather than each
    // claiming it, which would mirror one conversation onto both tabs.
    const everyTerminal = Object.values(all).flat();
    const matches = correlateSessions(sessions, everyTerminal as CorrelationTarget[]);

    const next: Record<string, TerminalInstance[]> = {};
    const finished: Array<{ projectId: string; terminalId: string }> = [];
    let changed = false;

    for (const [projectId, terminals] of Object.entries(all)) {
      const updated = terminals.map((t) => {
        const session = matches[t.id];
        const claudeStatus = session?.status;
        const busy = claudeStatus === 'busy' || claudeStatus === 'shell';
        const waiting = claudeStatus === 'waiting';
        if (
          t.claudeStatus === claudeStatus &&
          t.claudeSessionId === session?.sessionId &&
          (!claudeStatus || (t.busy === busy && t.waiting === waiting))
        ) {
          return t;
        }
        changed = true;
        if (!claudeStatus) {
          // The session is gone. Drop everything derived from it — leaving
          // busy set would strand the tab, since the byte heuristic only ever
          // clears a flag it set itself, and the title must revert to `name`.
          return {
            ...t,
            claudeStatus: undefined,
            claudeSessionId: undefined,
            claudeTitle: undefined,
            busy: false,
            waiting: false,
          };
        }
        if (t.busy && !busy && !t.isServer) finished.push({ projectId, terminalId: t.id });
        return { ...t, claudeStatus, claudeSessionId: session.sessionId, busy, waiting };
      });
      next[projectId] = updated;
    }

    if (!changed) return;
    set({ terminals: next });
    // busy → not busy is what the window flash reacts to; Claude-driven
    // transitions bypass setBusy, so notify explicitly.
    for (const { projectId } of finished) notifyBusyFinished(projectId, set);
  },

  clearNotification(projectId) {
    set((s) => {
      if (!s.notifiedProjectIds[projectId]) return s;
      const { [projectId]: _, ...rest } = s.notifiedProjectIds;
      return { notifiedProjectIds: rest };
    });
  },

  getTerminals(projectId) {
    return get().terminals[projectId] || EMPTY;
  },

  getServerTerminal(projectId) {
    return (get().terminals[projectId] || EMPTY).find((t) => t.isServer);
  },

  getServerTerminals(projectId) {
    return (get().terminals[projectId] || EMPTY).filter((t) => t.isServer);
  },
}));
