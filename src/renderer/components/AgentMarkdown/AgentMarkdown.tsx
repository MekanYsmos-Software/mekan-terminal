import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';

interface Props {
  children: string;
}

export default function AgentMarkdown({ children }: Props) {
  return (
    <div className="text-sm text-zinc-300 agent-markdown">
      <ReactMarkdown
        components={{
          code({ className, children: codeChildren, ...props }) {
            const match = /language-(\w+)/.exec(className || '');
            const code = String(codeChildren).replace(/\n$/, '');
            return match ? (
              <SyntaxHighlighter
                style={oneDark}
                language={match[1]}
                PreTag="div"
                customStyle={{
                  margin: '0.5rem 0',
                  borderRadius: '0.375rem',
                  fontSize: '0.75rem',
                  background: 'var(--color-surface-2, #1a1a1e)',
                }}
              >
                {code}
              </SyntaxHighlighter>
            ) : (
              <code className="bg-surface-2 px-1.5 py-0.5 rounded text-xs text-accent font-mono" {...props}>
                {codeChildren}
              </code>
            );
          },
          p: ({ children: content }) => <p className="mb-2 leading-relaxed">{content}</p>,
          ul: ({ children: content }) => <ul className="list-disc list-inside mb-2 space-y-1">{content}</ul>,
          ol: ({ children: content }) => <ol className="list-decimal list-inside mb-2 space-y-1">{content}</ol>,
          h1: ({ children: content }) => <h1 className="text-base font-semibold text-zinc-100 mb-2 mt-3">{content}</h1>,
          h2: ({ children: content }) => <h2 className="text-sm font-semibold text-zinc-100 mb-2 mt-3">{content}</h2>,
          h3: ({ children: content }) => <h3 className="text-sm font-medium text-zinc-200 mb-1 mt-2">{content}</h3>,
          blockquote: ({ children: content }) => (
            <blockquote className="border-l-2 border-accent/30 pl-3 my-2 text-zinc-400 italic">
              {content}
            </blockquote>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
