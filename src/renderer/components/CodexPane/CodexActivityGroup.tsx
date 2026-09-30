import { memo, useEffect, useRef, useState } from 'react';
import type { CodexTimelineNode } from '../../stores/codex-gui';
import { sameCodexActivityNode } from '../../stores/codex-gui';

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

function diffLineKind(line: string): 'addition' | 'deletion' | 'hunk' | 'metadata' | 'context' {
  if (line.startsWith('@@')) return 'hunk';
  if (/^(?:diff --git|index |--- |\+\+\+ |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename (?:from|to) |copy (?:from|to) |Binary files |GIT binary patch)/.test(line)) {
    return 'metadata';
  }
  if (line.startsWith('+')) return 'addition';
  if (line.startsWith('-')) return 'deletion';
  return 'context';
}

function diffLineClass(kind: ReturnType<typeof diffLineKind>): string {
  if (kind === 'addition') return 'bg-green-500/10 text-green-300';
  if (kind === 'deletion') return 'bg-red-500/10 text-red-300';
  if (kind === 'hunk') return 'bg-cyan-500/10 text-cyan-300';
  if (kind === 'metadata') return 'text-zinc-500';
  return 'text-zinc-400';
}

function ColorizedDiff({ diff }: { diff: string }) {
  return (
    <pre className="overflow-x-auto whitespace-pre rounded bg-black/20 py-1 font-mono text-xxs">
      {diff.split('\n').map((line, index) => {
        const kind = diffLineKind(line);
        return (
          <span
            key={`${index}-${line}`}
            data-diff-line={kind}
            className={`block min-h-[1lh] px-2 ${diffLineClass(kind)}`}
          >
            {line || ' '}
          </span>
        );
      })}
    </pre>
  );
}

function CodexActivityGroup({ node }: Props) {
  const fileGroup = node.kind === 'file-group';
  const [expanded, setExpanded] = useState(fileGroup);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(
    () => new Set(fileGroup ? node.items.map((item) => item.id) : []),
  );
  const seenItemIds = useRef(new Set(node.items.map((item) => item.id)));
  const singleCommand = node.kind === 'command-group'
    && node.items.length === 1
    && node.items[0].kind === 'command'
    ? node.items[0].command.trim()
    : '';

  useEffect(() => {
    if (!fileGroup) return;
    const newIds = node.items.map((item) => item.id).filter((id) => !seenItemIds.current.has(id));
    if (newIds.length === 0) return;
    for (const id of newIds) seenItemIds.current.add(id);
    setExpandedRows((current) => new Set([...current, ...newIds]));
  }, [fileGroup, node.items]);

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
        <span className="flex min-w-0 items-center gap-1">
          <span className="shrink-0">{node.failed ? `Warning: ${node.label}` : node.label}</span>
          {singleCommand && (
            <span title={singleCommand} className="truncate font-mono text-zinc-500">
              · {singleCommand}
            </span>
          )}
        </span>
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
                          <ColorizedDiff diff={change.diff} />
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

export default memo(CodexActivityGroup, (prev, next) => sameCodexActivityNode(prev.node, next.node));
