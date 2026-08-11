interface Props {
  projectId: string;
}

/**
 * Shown in place of the terminal grid when the selected project belongs to
 * another window. Bringing it back re-points the same live processes at this
 * window; nothing is restarted.
 */
export default function ProjectInOtherWindow({ projectId }: Props) {
  async function bringHere() {
    await window.mekan.window.claimProject(projectId);
  }

  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center max-w-xs">
        <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mx-auto mb-3">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="text-zinc-700">
            <rect x="2" y="6" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
            <path d="M9 6V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
        <div className="text-sm text-zinc-500 mb-1">This project is open in another window</div>
        <div className="text-xs text-zinc-600 mb-4">Its terminals are still running there.</div>
        <button
          onClick={bringHere}
          className="px-3 py-1.5 text-xs font-medium rounded-md bg-surface-3 text-zinc-300 hover:bg-accent hover:text-white transition-colors"
        >
          Bring to This Window
        </button>
      </div>
    </div>
  );
}
