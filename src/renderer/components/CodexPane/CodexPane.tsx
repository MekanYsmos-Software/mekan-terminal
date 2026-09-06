import { useEffect, useRef, useState } from 'react';
import { useCodexGuiStore } from '../../stores/codex-gui';
import CodexRequestCard from './CodexRequestCard';
import CodexTimeline from './CodexTimeline';

interface Props {
  paneId: string;
}

export default function CodexPane({ paneId }: Props) {
  const session = useCodexGuiStore((state) => state.sessions[paneId]);
  const ensureSession = useCodexGuiStore((state) => state.ensureSession);
  const addOptimisticUserMessage = useCodexGuiStore((state) => state.addOptimisticUserMessage);
  const handleEvent = useCodexGuiStore((state) => state.handleEvent);
  const [input, setInput] = useState('');
  const [userScrolled, setUserScrolled] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ensureSession(paneId);
    const unsubscribe = window.mekan.codexGui.onEvent(paneId, (event) => handleEvent(paneId, event));
    window.mekan.codexGui.attach(paneId).catch((error) => {
      handleEvent(paneId, {
        type: 'connection',
        state: 'disconnected',
        message: error instanceof Error ? error.message : String(error),
      });
    });
    return unsubscribe;
  }, [paneId, ensureSession, handleEvent]);

  useEffect(() => {
    if (!userScrolled) messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.timelineOrder, session?.items, session?.requests, userScrolled]);

  function handleScroll() {
    const element = messagesContainerRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 50;
    setUserScrolled(!nearBottom);
  }

  function resizeTextarea(element: HTMLTextAreaElement) {
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
  }

  async function handleSend() {
    const trimmed = input.trim();
    if (!session || !trimmed || session.activeTurnId || session.connection !== 'ready') return;
    const clientMessageId = crypto.randomUUID();
    addOptimisticUserMessage(paneId, clientMessageId, trimmed);
    setInput('');
    setUserScrolled(false);
    setTimeout(() => {
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    }, 0);
    try {
      await window.mekan.codexGui.send(paneId, trimmed, clientMessageId);
    } catch (error) {
      handleEvent(paneId, {
        type: 'warning',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function handleCancel() {
    try {
      await window.mekan.codexGui.interrupt(paneId);
    } catch (error) {
      handleEvent(paneId, {
        type: 'warning',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function handleRestart() {
    try {
      await window.mekan.codexGui.restart(paneId);
    } catch (error) {
      handleEvent(paneId, {
        type: 'connection',
        state: 'disconnected',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  }

  if (!session) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-zinc-600">
        Starting Codex GUI…
      </div>
    );
  }

  const disconnected = session.connection === 'disconnected';
  const canSend = session.connection === 'ready' && !session.activeTurnId && input.trim().length > 0;

  return (
    <div className="flex h-full flex-col">
      <div
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
      >
        {session.timelineOrder.length === 0 && !session.error && (
          <div className="flex h-full items-center justify-center text-center text-sm text-zinc-600">
            <div>
              <div className="mb-1 text-lg">Codex GUI</div>
              <div className="text-xs">
                {session.connection === 'starting' ? 'Starting a new conversation…' : 'Send a message to start'}
              </div>
            </div>
          </div>
        )}
        <CodexTimeline
          session={session}
          renderRequest={(request) => (
            <CodexRequestCard
              request={request}
              onRespond={(response) => window.mekan.codexGui.respond(paneId, response)}
            />
          )}
        />
        {session.error && (
          <div className="my-2 break-words rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {session.error}
          </div>
        )}
        <div className="flex min-h-6 items-center py-1">
          {session.activeTurnId && (
            <div className="flex gap-1" aria-label="Codex GUI is working">
              <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/60" />
              <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/60" style={{ animationDelay: '150ms' }} />
              <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/60" style={{ animationDelay: '300ms' }} />
            </div>
          )}
        </div>
        <div ref={messagesEndRef} />
      </div>

      <div className="flex-shrink-0 border-t border-border bg-surface-1 px-3 py-2">
        {disconnected && (
          <button
            type="button"
            onClick={() => void handleRestart()}
            className="mb-2 w-full rounded-lg bg-accent/20 px-3 py-2 text-xs font-medium text-accent hover:bg-accent/30"
          >
            Start new conversation
          </button>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            value={input}
            disabled={session.connection !== 'ready' || Boolean(session.activeTurnId)}
            onChange={(event) => {
              setInput(event.target.value);
              resizeTextarea(event.target);
            }}
            onKeyDown={handleKeyDown}
            placeholder={disconnected ? 'Start a new conversation to continue' : 'Message Codex GUI…'}
            rows={1}
            className="flex-1 resize-none rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-zinc-200 outline-none transition-colors placeholder:text-zinc-600 focus:border-accent/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
          {session.activeTurnId ? (
            <button
              type="button"
              onClick={() => void handleCancel()}
              title="Cancel"
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30"
            >
              <span className="h-2.5 w-2.5 rounded-sm bg-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!canSend}
              onClick={() => void handleSend()}
              title="Send (Enter)"
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-accent/20 text-accent transition-colors hover:bg-accent/30 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M1 6h10M7 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
