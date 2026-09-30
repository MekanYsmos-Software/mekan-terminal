import { create } from 'zustand';
import type { TerminalInstance, ShellType, TerminalConfig, ClaudeSession, CodexSession, TerminalSnapshot } from '@shared/types';
import { correlateSessions, type CorrelationTarget } from '@shared/claude-correlate';
import { toSnapshot, fromSnapshot } from '@shared/terminal-snapshot';
import { canonicalPath } from '@shared/path-normalize';
import { useProjectsStore } from './projects';
import { destroyTerminal } from './terminal-monitor';
import { useCodexGuiStore } from './codex-gui';

const EMPTY: TerminalInstance[] = [];

/**
 * How long a newly observed Claude status must persist before it is committed
 * to the UI. Sessions flap between idle/busy/waiting between polls; without a
 * hold the project cards and tab dots churn on transitions that never settle.
 */
const STATUS_HOLD_MS = 5000;

interface PendingStatus {
  status: TerminalInstance['claudeStatus'];
  sessionId: string | undefined;
  since: number;
}

/** terminalId → the status seen but not yet held long enough to commit. */
const pendingStatuses = new Map<string, PendingStatus>();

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
  // A window that is closed cannot be asked for its terminals, so keep the
  // main process's snapshot current on every layout change.
  window.mekan.window.reportSnapshot(projectId, terminals.map(toSnapshot));
}

const AUTO_NAME_RE = /^(PS|WSL|CMD|Claude|Codex|Codex GUI|Server) \d+$/;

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
 * A terminal in a background project going quiet is what the in-app
 * notification dot reports. Shared by the byte heuristic and by
 * Claude-driven transitions.
 */
function notifyBusyFinished(
  projectId: string,
  set: (partial: (s: TerminalsState) => Partial<TerminalsState>) => void,
) {
  if (useProjectsStore.getState().activeProjectId === projectId) return;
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
  adoptTerminals(projectId: string, snapshots: TerminalSnapshot[]): void;
  releaseProject(projectId: string): void;
  snapshotProject(projectId: string): TerminalSnapshot[];
  updateStatus(projectId: string, terminalId: string, status: TerminalInstance['status'], exitCode: number | null): void;
  setBusy(projectId: string, terminalId: string, busy: boolean): void;
  setWaiting(projectId: string, terminalId: string, waiting: boolean): void;
  setClaudeContext(projectId: string, terminalId: string, percent: number): void;
  setClaudeTitle(projectId: string, terminalId: string, title: string): void;
  applyClaudeSessions(sessions: ClaudeSession[]): void;
  setCodexTitle(projectId: string, terminalId: string, title: string): void;
  applyCodexSessions(sessions: CodexSession[]): void;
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
    // Claude uses its chat pane; project terminals offer shell-like sessions.
    set({ availableShells: shells.filter((s) =>
      s === 'pwsh' || s === 'wsl' || s === 'codex' || s === 'codex-gui'
    ) });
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
    } else if (shell === 'codex-gui') {
      id = await window.mekan.codexGui.spawn(projectId, cwd);
    } else {
      id = await window.mekan.terminal.spawn(projectId, cwd, shell);
    }
    const shellLabel = shell === 'pwsh'
      ? 'PS'
      : shell === 'wsl'
        ? 'WSL'
        : shell === 'claude'
          ? 'Claude'
          : shell === 'codex'
            ? 'Codex'
            : shell === 'codex-gui'
              ? 'Codex GUI'
              : 'CMD';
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
    // An adoption can land while the layout was being read. Its terminals are
    // already-running processes, so spawning from the layout on top of them
    // would double every PTY and write a layout with twice the terminals.
    if ((get().terminals[projectId] ?? []).length > 0) return;
    let spawned = 0;
    for (const cfg of layout.terminals) {
      // Each spawn awaits too, so re-check every iteration: anything in the
      // list beyond what this loop put there came from an adoption.
      if ((get().terminals[projectId] ?? []).length > spawned) return;
      if (cfg.isServer) continue;
      await get().spawnTerminal(projectId, cfg.cwd, cfg.shell);
      const terms = get().terminals[projectId] || [];
      const last = terms[terms.length - 1];
      if (!last) continue;
      spawned = terms.length;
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
    const terminal = (get().terminals[projectId] || []).find((t) => t.id === terminalId);
    // Drop the pane from the view and kill the process first. Tearing down the
    // xterm instance can throw (the WebGL renderer's dispose is not exception
    // free); doing it before the removal would let that error abort the close,
    // stranding the pane on screen so it takes a second click to shut.
    const updated = (get().terminals[projectId] || []).filter((t) => t.id !== terminalId);
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    saveLayout(projectId, updated);
    if (terminal?.shell === 'claude') {
      window.mekan.claude.kill(terminalId);
    } else if (terminal?.shell === 'codex-gui') {
      window.mekan.codexGui.kill(terminalId);
      useCodexGuiStore.getState().removeSession(terminalId);
    } else {
      window.mekan.terminal.kill(terminalId);
    }
    destroyTerminal(terminalId);
  },

  async restartTerminal(projectId, terminalId) {
    const old = (get().terminals[projectId] || []).find((t) => t.id === terminalId);
    if (!old) return;
    destroyTerminal(terminalId);
    const newId = await window.mekan.terminal.restart(terminalId);
    if (!newId) return;
    const updated = (get().terminals[projectId] || []).map((t) =>
      t.id === terminalId ? { ...t, id: newId, status: 'running' as const, exitCode: null, busy: false, waiting: false } : t
    );
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: updated },
    }));
    // The id changed, so the snapshot main holds for the next adopting window
    // would otherwise still name the killed PTY.
    saveLayout(projectId, updated);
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

  adoptTerminals(projectId, snapshots) {
    // The processes are already running in the main process; this only
    // rebuilds the view of them. No spawn, no layout write — the layout on
    // disk is unchanged by a move between windows.
    set((s) => ({
      terminals: { ...s.terminals, [projectId]: snapshots.map(fromSnapshot) },
    }));
  },

  releaseProject(projectId) {
    // Drop the project's terminals from this window without killing anything:
    // the receiving window adopts the same live processes.
    for (const t of get().terminals[projectId] || EMPTY) {
      destroyTerminal(t.id);
      if (t.shell === 'codex-gui') useCodexGuiStore.getState().removeSession(t.id);
    }
    set((s) => {
      const { [projectId]: _, ...rest } = s.terminals;
      return { terminals: rest };
    });
  },

  snapshotProject(projectId) {
    return (get().terminals[projectId] || EMPTY).map(toSnapshot);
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

  setCodexTitle(projectId, terminalId, title) {
    const current = get().terminals[projectId] || [];
    if (!current.some((t) => t.id === terminalId && t.codexTitle !== title)) return;
    set((s) => ({
      terminals: {
        ...s.terminals,
        [projectId]: current.map((t) =>
          t.id === terminalId ? { ...t, codexTitle: title } : t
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

    // cwds that still have a live interactive Claude session. A terminal can
    // lose its match either because Claude actually exited or merely because a
    // same-cwd sibling made the correlation ambiguous; this set tells the two
    // apart so we only discard the OSC title in the first case.
    const liveCwds = new Set(
      sessions.filter((s) => s.kind === 'interactive').map((s) => canonicalPath(s.cwd)),
    );

    const next: Record<string, TerminalInstance[]> = {};
    const finished: Array<{ projectId: string; terminalId: string }> = [];
    const seen = new Set<string>();
    const now = Date.now();
    let changed = false;

    for (const [projectId, terminals] of Object.entries(all)) {
      const updated = terminals.map((t) => {
        seen.add(t.id);
        const session = matches[t.id];
        const claudeStatus = session?.status;
        // `shell` means the turn is over but a background shell (e.g. a dev
        // server) is still running — Claude is idle at its prompt, not working.
        const busy = claudeStatus === 'busy';
        const waiting = claudeStatus === 'waiting';
        if (
          t.claudeStatus === claudeStatus &&
          t.claudeSessionId === session?.sessionId &&
          (!claudeStatus || (t.busy === busy && t.waiting === waiting))
        ) {
          // Back to what is already on screen — whatever was pending was a blip.
          pendingStatuses.delete(t.id);
          return t;
        }

        // Something differs. Hold it until it has stayed put for STATUS_HOLD_MS;
        // a status that flips again before then restarts the clock.
        const pending = pendingStatuses.get(t.id);
        if (!pending || pending.status !== claudeStatus || pending.sessionId !== session?.sessionId) {
          pendingStatuses.set(t.id, { status: claudeStatus, sessionId: session?.sessionId, since: now });
          return t;
        }
        if (now - pending.since < STATUS_HOLD_MS) return t;
        pendingStatuses.delete(t.id);

        changed = true;
        if (!claudeStatus) {
          // The match is gone. Always drop the session-derived flags — leaving
          // busy set would strand the tab, since the byte heuristic only ever
          // clears a flag it set itself. But the title comes from the terminal's
          // own OSC stream, not the session scan, so only discard it when Claude
          // has truly left this cwd. Clearing it on a merely ambiguous poll both
          // shows the wrong tab name and, because an ambiguous cwd needs the
          // title to disambiguate, permanently blocks re-correlation until the
          // next OSC emission that may never come.
          const claudeStillHere = liveCwds.has(canonicalPath(t.cwd));
          return {
            ...t,
            claudeStatus: undefined,
            claudeSessionId: undefined,
            claudeTitle: claudeStillHere ? t.claudeTitle : undefined,
            busy: false,
            waiting: false,
          };
        }
        if (t.busy && !busy && !t.isServer) finished.push({ projectId, terminalId: t.id });
        return { ...t, claudeStatus, claudeSessionId: session.sessionId, busy, waiting };
      });
      next[projectId] = updated;
    }

    for (const id of pendingStatuses.keys()) {
      if (!seen.has(id)) pendingStatuses.delete(id);
    }

    if (!changed) return;
    set({ terminals: next });
    // busy → not busy is what the notification dot reacts to; Claude-driven
    // transitions bypass setBusy, so notify explicitly.
    for (const { projectId } of finished) notifyBusyFinished(projectId, set);
  },

  applyCodexSessions(sessions) {
    const all = get().terminals;
    const next: Record<string, TerminalInstance[]> = {};
    const sessionsByCwd = new Map<string, CodexSession[]>();
    let changed = false;

    for (const session of sessions) {
      const key = canonicalPath(session.cwd);
      const current = sessionsByCwd.get(key) ?? [];
      current.push(session);
      sessionsByCwd.set(key, current);
    }

    for (const values of sessionsByCwd.values()) {
      values.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    for (const [projectId, terminals] of Object.entries(all)) {
      const updated = terminals.map((t) => {
        if (t.shell !== 'codex') return t;
        const candidates = sessionsByCwd.get(canonicalPath(t.cwd)) ?? [];
        const titled = t.codexTitle
          ? candidates.find((s) => s.title === t.codexTitle)
          : undefined;
        const current = t.codexSessionId
          ? candidates.find((s) => s.sessionId === t.codexSessionId || s.threadId === t.codexSessionId)
          : undefined;
        const session = titled ?? current ?? (candidates.length === 1 ? candidates[0] : undefined);

        if (!session) {
          if (!t.codexStatus && !t.codexSessionId) return t;
          changed = true;
          return {
            ...t,
            codexStatus: undefined,
            codexSessionId: undefined,
            busy: false,
            waiting: false,
          };
        }

        const busy = session.status === 'active';
        const waiting =
          session.status === 'waiting-on-approval' ||
          session.status === 'waiting-on-user' ||
          session.status === 'error';
        const title = session.title || t.codexTitle;
        if (
          t.codexStatus === session.status &&
          t.codexSessionId === session.sessionId &&
          t.codexTitle === title &&
          t.busy === busy &&
          t.waiting === waiting
        ) {
          return t;
        }

        changed = true;
        return {
          ...t,
          codexStatus: session.status,
          codexSessionId: session.sessionId,
          codexTitle: title,
          busy,
          waiting,
        };
      });
      next[projectId] = updated;
    }

    if (!changed) return;
    set({ terminals: next });

    for (const [projectId, terminals] of Object.entries(all)) {
      const updated = next[projectId] || EMPTY;
      for (const before of terminals) {
        if (before.shell !== 'codex' || !before.busy || before.isServer) continue;
        const after = updated.find((t) => t.id === before.id);
        if (after && !after.busy) notifyBusyFinished(projectId, set);
      }
    }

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
