import { useState } from 'react';
import type { CodexTimelineNode } from '../../stores/codex-gui';

type ActivityGroup = Extract<CodexTimelineNode, { kind: 'command-group' | 'file-group' }>;

interface Props {
  node: ActivityGroup;
}

function statusText(status: ActivityGroup['items'][number]['status']): string {
  switch (status) {
    case 'in-progress': return 'Running';
    case 'completed': return 'Completed';
    case 'failed': return 'Failed';
    case 'declined': return 'Declined';
    case 'interrupted': return 'Interrupted';
  }
}

function statusClass(status: ActivityGroup['items'][number]['status']): string {
  if (status === 'failed' || status === 'declined') return 'text-red-400';
  if (status === 'in-progress') return 'text-amber-400';
  if (status === 'interrupted') return 'text-zinc-500';
  return 'text-green-400';
}

export default function CodexActivityGroup({ node }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());

  function toggleRow(id: string) {
    setExpandedRows((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="my-2 rounded-md border border-border bg-surface-1 text-xs">
      <button
        type="button"
        data-failed={node.failed}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left ${
          node.failed ? 'text-red-300' : 'text-zinc-400'
        }`}
      >
        <span>{node.failed ? `Warning: ${node.label}` : node.label}</span>
        <span aria-hidden="true">{expanded ? '⌄' : '›'}</span>
      </button>

      {expanded && (
        <div className="border-t border-border">
          {node.items.map((item) => {
            const rowExpanded = expandedRows.has(item.id);
            const command = item.kind === 'command';
            const summary = command
              ? item.command || 'Command'
              : item.changes.map((change) => change.path).filter(Boolean).join(', ') || 'File change';
            return (
              <div key={item.id} className="border-b border-border/60 last:border-b-0">
                <button
                  type="button"
                  aria-expanded={rowExpanded}
                  onClick={() => toggleRow(item.id)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left"
                >
                  <span className={statusClass(item.status)}>{statusText(item.status)}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-zinc-500">{summary}</span>
                  <span aria-hidden="true">{rowExpanded ? '⌄' : '›'}</span>
                </button>
                {rowExpanded && command && (
                  <div className="space-y-1.5 border-t border-border/50 px-3 py-2">
                    <pre className="whitespace-pre-wrap break-words text-xxs text-zinc-400">{item.command}</pre>
                    {item.cwd && <div className="truncate text-zinc-600">{item.cwd}</div>}
                    <div className="flex gap-3 text-zinc-600">
                      {item.exitCode !== null && <span>Exit {item.exitCode}</span>}
                      {item.durationMs !== null && <span>{item.durationMs} ms</span>}
                    </div>
                    {item.output && (
                      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words text-xxs text-zinc-400">
                        {item.output}
                      </pre>
                    )}
                  </div>
                )}
                {rowExpanded && !command && (
                  <div className="space-y-2 border-t border-border/50 px-3 py-2">
                    {item.changes.map((change, index) => (
                      <div key={`${change.path}-${index}`} className="space-y-1">
                        <div className="flex gap-2 text-xxs">
                          <span className="text-accent">{change.kind}</span>
                          <span className="break-all font-mono text-zinc-500">{change.path}</span>
                        </div>
                        {change.diff && (
                          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words text-xxs text-zinc-400">
                            {change.diff}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
