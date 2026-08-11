import type { TerminalInstance, TerminalSnapshot } from './types';

/**
 * Reduce a live terminal to what another window needs to display it. Derived
 * state (busy/waiting, Claude status and title) is deliberately dropped: the
 * receiving window recomputes it from its own session scan and output
 * heuristics, and carrying a stale value across would strand the tab.
 */
export function toSnapshot(t: TerminalInstance): TerminalSnapshot {
  return {
    id: t.id,
    projectId: t.projectId,
    status: t.status,
    exitCode: t.exitCode,
    cwd: t.cwd,
    shell: t.shell,
    isServer: t.isServer,
    name: t.name,
    nameSource: t.nameSource,
    createdAt: t.createdAt,
  };
}

export function fromSnapshot(s: TerminalSnapshot): TerminalInstance {
  return {
    id: s.id,
    projectId: s.projectId,
    status: s.status,
    exitCode: s.exitCode,
    cwd: s.cwd,
    shell: s.shell,
    isServer: s.isServer,
    name: s.name,
    nameSource: s.nameSource,
    createdAt: s.createdAt,
    busy: false,
    waiting: false,
  };
}
