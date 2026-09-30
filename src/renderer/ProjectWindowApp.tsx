import { useEffect, useState } from 'react';
import TerminalGrid from './components/TerminalGrid/TerminalGrid';
import { useProjectsStore } from './stores/projects';
import { useTerminalsStore } from './stores/terminals';
import { useWindowsStore } from './stores/windows';

const WINDOW_TITLE = 'Mekan Terminal';

interface Props {
  projectId: string;
}

/**
 * The window a single project is opened into. Same terminal grid as the main
 * window, without the sidebar or git panel — the project cannot be switched
 * here, so there is nothing to navigate between.
 */
export default function ProjectWindowApp({ projectId }: Props) {
  const [maximized, setMaximized] = useState(false);
  // The grid restores a layout by spawning when it finds no terminals, which
  // would race the adoption already in flight and orphan a duplicate set of
  // processes. Hold it back until the first adopt attempt has settled.
  const [adopted, setAdopted] = useState(false);
  const load = useProjectsStore((s) => s.load);
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === projectId) ?? null);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);

  useEffect(() => {
    load();
    useWindowsStore.getState().init();
    setActiveProject(projectId);
  }, [load, setActiveProject, projectId]);

  useEffect(() => {
    async function adopt() {
      // Main queues pending adoptions, so drain until nothing is left.
      for (;;) {
        const payload = await window.mekan.window.requestAdopt();
        if (!payload) return;
        useTerminalsStore.getState().adoptTerminals(payload.projectId, payload.terminals);
      }
    }
    // Whether or not anything was adopted, the grid is free to restore once
    // this has settled.
    adopt().finally(() => setAdopted(true));
    const offAdopt = window.mekan.window.onAdoptAvailable(() => { adopt(); });
    const offMaximized = window.mekan.window.onMaximizedChange(setMaximized);
    const offOwnership = window.mekan.window.onOwnershipChanged((state) => {
      useWindowsStore.getState().setOwnership(state);
    });
    const offSessions = window.mekan.claudeSessions.onUpdate((sessions) => {
      useTerminalsStore.getState().applyClaudeSessions(sessions);
    });
    const offCodexSessions = window.mekan.codexSessions.onUpdate((sessions) => {
      useTerminalsStore.getState().applyCodexSessions(sessions);
    });
    return () => { offAdopt(); offMaximized(); offOwnership(); offSessions(); offCodexSessions(); };
  }, []);

  useEffect(() => {
    document.title = WINDOW_TITLE;
  }, []);

  return (
    <div className="flex flex-col h-screen w-screen bg-surface-0 text-zinc-200 overflow-hidden">
      <div
        className={`titlebar-drag h-10 bg-gradient-header border-b border-border flex items-center justify-between pl-4 flex-shrink-0 ${maximized ? 'pt-2' : ''}`}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="flex items-center gap-2 min-w-0">
          {project?.logo ? (
            <img src={project.logo} alt="" className="w-5 h-5 rounded object-cover" />
          ) : (
            <div className="w-5 h-5 rounded bg-surface-3 flex items-center justify-center text-xxs text-zinc-500">
              {(project?.name ?? '?').charAt(0).toUpperCase()}
            </div>
          )}
          <span className="text-xs font-semibold text-zinc-400 tracking-wide truncate">
            {WINDOW_TITLE}
          </span>
        </div>
        <div className="titlebar-no-drag flex items-center h-full">
          <button
            onClick={() => window.mekan.window.close()}
            className="px-3 h-10 text-xxs text-zinc-500 hover:text-zinc-200 transition-colors cursor-default outline-none"
            title="Return this project to the main window"
          >
            Send to Main Window
          </button>
          <button
            onClick={() => window.mekan.window.minimize()}
            className="w-11 h-10 flex items-center justify-center text-zinc-500 hover:text-zinc-200 hover:bg-white/5 transition-colors cursor-default outline-none"
            title="Minimize"
          >
            <svg width="10" height="1" viewBox="0 0 10 1"><rect width="10" height="1" fill="currentColor" /></svg>
          </button>
          <button
            onClick={() => window.mekan.window.maximize()}
            className="w-11 h-10 flex items-center justify-center text-zinc-500 hover:text-zinc-200 hover:bg-white/5 transition-colors cursor-default outline-none"
            title={maximized ? 'Restore Down' : 'Maximize'}
            aria-label={maximized ? 'Restore Down' : 'Maximize'}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              {maximized ? (
                <>
                  <path d="M2.5 2.5V0.5H9.5V7.5H7.5" stroke="currentColor" strokeWidth="1" />
                  <rect x="0.5" y="2.5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1" />
                </>
              ) : (
                <rect x="0.5" y="0.5" width="9" height="9" rx="1" stroke="currentColor" strokeWidth="1" />
              )}
            </svg>
          </button>
          <button
            onClick={() => window.mekan.window.close()}
            className="w-11 h-10 flex items-center justify-center text-zinc-500 hover:text-white hover:bg-red-500/80 transition-colors cursor-default outline-none"
            title="Close"
          >
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1L9 9M9 1L1 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0">
        <div className="flex-1 flex flex-col min-w-0 relative">
          {adopted && <TerminalGrid />}
        </div>
      </div>
    </div>
  );
}
