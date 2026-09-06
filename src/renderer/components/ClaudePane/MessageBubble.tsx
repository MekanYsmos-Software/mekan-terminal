import type { ClaudeMessage } from '@shared/types';
import AgentMarkdown from '../AgentMarkdown/AgentMarkdown';
import ToolUseBlock from './ToolUseBlock';

interface Props {
  message: ClaudeMessage;
}

export default function MessageBubble({ message }: Props) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end mb-3">
        <div className="max-w-[85%] bg-surface-2 rounded-lg px-3 py-2 text-sm text-zinc-200 whitespace-pre-wrap">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div className="mb-3">
      <AgentMarkdown>{message.content}</AgentMarkdown>
      {message.toolUse?.map((entry, i) => (
        <ToolUseBlock key={i} entry={entry} />
      ))}
    </div>
  );
}
