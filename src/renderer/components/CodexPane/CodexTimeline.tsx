import type { ReactNode } from 'react';
import type { CodexGuiSessionState, CodexGuiStoredRequest } from '@shared/codex-gui';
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

        const { item } = node;
        if (item.kind === 'user') {
          return (
            <div key={item.id} className="flex justify-end py-1">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-surface-2 px-3 py-2 text-sm text-zinc-200">
                {item.text}
              </div>
            </div>
          );
        }
        if (item.kind === 'assistant') {
          return <AgentMarkdown key={item.id}>{item.text}</AgentMarkdown>;
        }
        if (item.kind === 'reasoning') {
          return (
            <details key={item.id} className="rounded-md border border-border bg-surface-1 px-3 py-2 text-xs">
              <summary className="cursor-pointer text-zinc-500">Thought process · {itemStatus(item)}</summary>
              <pre className="mt-2 whitespace-pre-wrap text-xxs text-zinc-500">{item.summary}</pre>
            </details>
          );
        }
        if (item.kind === 'mcp') {
          return (
            <details key={item.id} className="rounded-md border border-border bg-surface-1 px-3 py-2 text-xs">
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
          <details key={item.id} className="rounded-md border border-border bg-surface-1 px-3 py-2 text-xs">
            <summary className="cursor-pointer text-zinc-500">{itemStatus(item)} · {item.label}</summary>
            <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xxs text-zinc-500">
              {JSON.stringify(item.details, null, 2)}
            </pre>
          </details>
        );
      })}
    </div>
  );
}
