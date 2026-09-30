import { memo, type ReactNode } from 'react';
import type { CodexGuiImageAttachment, CodexGuiItem, CodexGuiSessionState, CodexGuiStoredRequest } from '@shared/codex-gui';
import { groupCodexTimeline, resolveCodexTimeline } from '../../stores/codex-gui';
import AgentMarkdown from '../AgentMarkdown/AgentMarkdown';
import CodexActivityGroup from './CodexActivityGroup';

interface Props {
  session: CodexGuiSessionState;
  renderRequest(request: CodexGuiStoredRequest): ReactNode;
}

function itemStatus(item: { status: string }): string {
  return item.status === 'in-progress' ? 'Running' : item.status;
}

function imageName(image: CodexGuiImageAttachment): string {
  return image.name || image.path.split(/[\\/]/).pop() || 'Image';
}

// Memoized per item so a streaming turn only re-renders (and re-parses markdown
// for) the single item receiving deltas. The reducer keeps untouched items
// reference-equal, so React.memo's default shallow compare skips every other
// row instead of re-rendering the whole transcript on each token.
const CodexTimelineItem = memo(function CodexTimelineItem({ item }: { item: CodexGuiItem }) {
  if (item.kind === 'user') {
    return (
      <div className="flex justify-end py-1">
        <div className="max-w-[85%] rounded-lg bg-surface-2 px-3 py-2 text-sm text-zinc-200">
          {item.images.length > 0 && (
            <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
              {item.images.map((image) => image.previewUrl ? (
                <img
                  key={image.path}
                  src={image.previewUrl}
                  alt={imageName(image)}
                  title={image.path}
                  className="max-h-40 max-w-56 rounded-md border border-border object-contain"
                />
              ) : (
                <span key={image.path} title={image.path} className="max-w-48 truncate rounded bg-black/20 px-2 py-1 text-xxs text-zinc-400">
                  {imageName(image)}
                </span>
              ))}
            </div>
          )}
          {item.text && <div className="whitespace-pre-wrap">{item.text}</div>}
          {item.status === 'failed' && (
            <div className="mt-1 text-right text-xxs font-medium uppercase tracking-wide text-red-400">
              Not sent
            </div>
          )}
        </div>
      </div>
    );
  }
  if (item.kind === 'assistant') {
    return <AgentMarkdown>{item.text}</AgentMarkdown>;
  }
  if (item.kind === 'reasoning') {
    return item.status === 'in-progress'
      ? <div role="status" className="py-1 text-xs text-zinc-500">Thinking…</div>
      : null;
  }
  if (item.kind === 'mcp') {
    return (
      <details className="rounded-md border border-border bg-surface-1 px-3 py-2 text-xs">
        <summary className="cursor-pointer text-zinc-500">
          {itemStatus(item)} · {[item.server, item.tool].filter(Boolean).join('/') || 'MCP activity'}
        </summary>
        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xxs text-zinc-500">
          {JSON.stringify({ arguments: item.arguments, output: item.output, error: item.error, progress: item.progress }, null, 2)}
        </pre>
      </details>
    );
  }
  if (item.kind !== 'tool') return null;
  return (
    <details className="rounded-md border border-border bg-surface-1 px-3 py-2 text-xs">
      <summary className="cursor-pointer text-zinc-500">{itemStatus(item)} · {item.label}</summary>
      <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xxs text-zinc-500">
        {JSON.stringify(item.details, null, 2)}
      </pre>
    </details>
  );
});

export default function CodexTimeline({ session, renderRequest }: Props) {
  const nodes = groupCodexTimeline(resolveCodexTimeline(session));

  return (
    <div className="space-y-2">
      {nodes.map((node, index) => {
        if (node.kind === 'command-group' || node.kind === 'file-group') {
          return <CodexActivityGroup key={`${node.kind}-${index}`} node={node} />;
        }
        if (node.kind === 'request') {
          return <div key={`request-${node.request.requestId}`}>{renderRequest(node.request)}</div>;
        }
        return <CodexTimelineItem key={node.item.id} item={node.item} />;
      })}
    </div>
  );
}
