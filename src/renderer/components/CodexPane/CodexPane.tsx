import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  CodexGuiControls,
  CodexGuiImageAttachment,
  CodexGuiSettingsPatch,
} from '@shared/codex-gui';
import { useCodexGuiStore } from '../../stores/codex-gui';
import CodexRequestCard from './CodexRequestCard';
import CodexTimeline from './CodexTimeline';
import VoiceButton from '../VoiceButton/VoiceButton';

interface Props {
  paneId: string;
}

export function shouldSubmitCodexMessage(
  event: Pick<React.KeyboardEvent<HTMLTextAreaElement>, 'key' | 'shiftKey' | 'ctrlKey'>,
): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.ctrlKey;
}

export function insertCodexComposerNewline(
  draft: string,
  selectionStart: number,
  selectionEnd: number,
): { value: string; cursor: number } {
  return {
    value: `${draft.slice(0, selectionStart)}\n${draft.slice(selectionEnd)}`,
    cursor: selectionStart + 1,
  };
}

export function resizeCodexComposer(element: HTMLTextAreaElement): void {
  element.style.height = 'auto';
  element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
}

export function applyCodexComposerNewline(
  textarea: HTMLTextAreaElement,
  draft: string,
): string {
  const next = insertCodexComposerNewline(draft, textarea.selectionStart, textarea.selectionEnd);
  textarea.value = next.value;
  textarea.setSelectionRange(next.cursor, next.cursor);
  resizeCodexComposer(textarea);
  return next.value;
}

export function appendCodexDictation(draft: string, phrase: string): string {
  const separator = draft.length > 0 && !/\s$/.test(draft) ? ' ' : '';
  return `${draft}${separator}${phrase.trim()} `;
}

const CODEX_SLASH_COMMANDS = [
  { name: '/model', description: 'Choose the model' },
  { name: '/reasoning', description: 'Choose reasoning effort' },
  { name: '/permissions', description: 'Choose access and approval permissions' },
  { name: '/plan', description: 'Toggle Plan mode' },
  { name: '/personality', description: 'Choose response personality' },
  { name: '/fast', description: 'Toggle the Fast service tier' },
  { name: '/review', description: 'Review uncommitted changes' },
  { name: '/compact', description: 'Compact conversation context' },
  { name: '/new', description: 'Start a new conversation' },
  { name: '/status', description: 'Show current conversation settings' },
] as const;

type CodexSlashCommandName = typeof CODEX_SLASH_COMMANDS[number]['name'];

export function parseCodexSlashCommand(
  input: string,
): { command: CodexSlashCommandName extends `/${infer Name}` ? Name : never; argument: string } | null {
  const match = input.trim().match(/^\/([a-z-]+)(?:\s+(.*))?$/i);
  if (!match) return null;
  const name = `/${match[1].toLowerCase()}` as CodexSlashCommandName;
  if (!CODEX_SLASH_COMMANDS.some((command) => command.name === name)) return null;
  return {
    command: name.slice(1) as CodexSlashCommandName extends `/${infer Name}` ? Name : never,
    argument: (match[2] ?? '').trim(),
  };
}

export function getCodexSlashSuggestions(input: string): Array<{ name: string; description: string }> {
  const trimmed = input.trimStart().toLowerCase();
  if (!trimmed.startsWith('/') || trimmed.includes(' ')) return [];
  return CODEX_SLASH_COMMANDS.filter((command) => command.name.startsWith(trimmed));
}

export function formatCodexPermission(id: string): string {
  if (id === ':read-only') return 'Read Only';
  if (id === ':workspace') return 'Workspace';
  if (id === ':danger-full-access') return 'Full Access (Bypass)';
  return id.replace(/^:/, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function isCodexSlashCommandAvailable(command: string, activeTurn: boolean): boolean {
  return !activeTurn || command === 'status' || command === 'new';
}

function selectedCodexModel(controls: CodexGuiControls) {
  return controls.models.find((model) => model.model === controls.model) ?? null;
}

export function resolveCodexPermissionArgument(
  argument: string,
  permissions: Array<{ id: string }>,
): string {
  const normalized = argument.trim().toLowerCase();
  const exactProfile = permissions.find((permission) => permission.id.toLowerCase() === normalized);
  if (exactProfile) return exactProfile.id;
  if (['bypass', 'full', 'full-access', 'danger-full-access'].includes(normalized)) {
    return ':danger-full-access';
  }
  if (['workspace', 'auto'].includes(normalized)) return ':workspace';
  if (['read-only', 'readonly', 'read'].includes(normalized)) return ':read-only';
  return argument.startsWith(':') ? argument : `:${argument}`;
}

export function restoreCodexDraft(submitted: string, current: string): string {
  if (!submitted) return current;
  return current ? `${submitted}\n${current}` : submitted;
}

export function mergeCodexAttachments(
  submitted: CodexGuiImageAttachment[],
  current: CodexGuiImageAttachment[],
): CodexGuiImageAttachment[] {
  const paths = new Set<string>();
  return [...submitted, ...current].filter((attachment) => {
    const key = attachment.path.toLowerCase();
    if (!attachment.path || paths.has(key) || paths.size >= 8) return false;
    paths.add(key);
    return true;
  });
}

const CODEX_COMPOSER_FOCUS_EXCLUSIONS = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'option',
  'summary',
  '[contenteditable]',
  '[role="button"]',
  '[role="link"]',
].join(', ');

export function shouldFocusCodexComposer(
  target: { closest(selector: string): unknown } | null,
  selectedText: string,
): boolean {
  return selectedText.length === 0
    && target !== null
    && !target.closest(CODEX_COMPOSER_FOCUS_EXCLUSIONS);
}

export function codexAutoScrollMode(
  positioned: boolean,
  userScrolled: boolean,
): 'instant' | 'smooth' | 'none' {
  if (userScrolled) return 'none';
  return positioned ? 'smooth' : 'instant';
}

export default function CodexPane({ paneId }: Props) {
  const session = useCodexGuiStore((state) => state.sessions[paneId]);
  const ensureSession = useCodexGuiStore((state) => state.ensureSession);
  const addOptimisticUserMessage = useCodexGuiStore((state) => state.addOptimisticUserMessage);
  const markOptimisticUserMessageFailed = useCodexGuiStore((state) => state.markOptimisticUserMessageFailed);
  const handleEvent = useCodexGuiStore((state) => state.handleEvent);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<CodexGuiImageAttachment[]>([]);
  const [userScrolled, setUserScrolled] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const positionedPaneRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<CodexGuiImageAttachment[]>([]);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => () => {
    for (const attachment of attachmentsRef.current) {
      if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
    }
  }, []);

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

  useLayoutEffect(() => {
    if (!session || session.timelineOrder.length === 0) return;
    const positioned = positionedPaneRef.current === paneId;
    const mode = codexAutoScrollMode(positioned, positioned && userScrolled);
    if (mode === 'none') return;
    // Scroll the messages container itself, not messagesEndRef.scrollIntoView():
    // scrollIntoView walks up and scrolls every scrollable ancestor, including
    // the overflow-hidden grid cell, which drags the pane header out of view.
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: mode === 'smooth' ? 'smooth' : 'auto' });
    }
    positionedPaneRef.current = paneId;
  }, [paneId, session?.timelineOrder, session?.items, session?.requests, userScrolled]);

  function handleScroll() {
    const element = messagesContainerRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 50;
    setUserScrolled(!nearBottom);
  }

  function addAttachments(next: CodexGuiImageAttachment[]) {
    setAttachments((current) => {
      const paths = new Set(current.map((attachment) => attachment.path.toLowerCase()));
      const accepted = next.filter((attachment) => {
        const key = attachment.path.toLowerCase();
        if (!attachment.path || paths.has(key)) {
          if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
          return false;
        }
        paths.add(key);
        return true;
      });
      const combined = [...current, ...accepted];
      for (const overflow of combined.slice(8)) {
        if (overflow.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(overflow.previewUrl);
      }
      return combined.slice(0, 8);
    });
  }

  function addImageFiles(files: FileList | File[]) {
    const images = Array.from(files)
      .filter((file) => file.type.startsWith('image/'))
      .map((file) => ({
        path: window.mekan.utils.getPathForFile(file),
        name: file.name,
        previewUrl: URL.createObjectURL(file),
      }));
    addAttachments(images);
  }

  function removeAttachment(path: string) {
    setAttachments((current) => current.filter((attachment) => {
      if (attachment.path !== path) return true;
      if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
      return false;
    }));
  }

  async function handlePaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (![...event.clipboardData.items].some((item) => item.type.startsWith('image/'))) return;
    event.preventDefault();
    try {
      const attachment = await window.mekan.codexGui.pasteImage(paneId);
      if (attachment) addAttachments([attachment]);
    } catch (error) {
      handleEvent(paneId, {
        type: 'warning',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!session || !['ready', 'running'].includes(session.connection)) return;
    addImageFiles(event.dataTransfer.files);
  }

  async function handleSend() {
    const trimmed = input.trim();
    if (trimmed.startsWith('/')) {
      const handled = await executeSlashCommand(trimmed);
      if (!handled) setCommandNotice(`Unknown command: ${trimmed.split(/\s+/)[0]}`);
      return;
    }
    if (!session || (!trimmed && attachments.length === 0) || !['ready', 'running'].includes(session.connection)) return;
    const clientMessageId = crypto.randomUUID();
    const sentAttachments = attachments;
    const attachmentPayload = sentAttachments.map(({ path, name }) => ({ path, name }));
    addOptimisticUserMessage(paneId, clientMessageId, trimmed, sentAttachments);
    setInput('');
    setAttachments([]);
    setUserScrolled(false);
    setTimeout(() => {
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    }, 0);
    const sendingThreadId = session.threadId;
    try {
      const sending = window.mekan.codexGui.send(paneId, trimmed, clientMessageId, attachmentPayload);
      await sending;
    } catch (error) {
      const currentSession = useCodexGuiStore.getState().sessions[paneId];
      if (currentSession?.threadId !== sendingThreadId) return;
      markOptimisticUserMessageFailed(paneId, clientMessageId);
      setInput((current) => restoreCodexDraft(trimmed, current));
      setAttachments((current) => {
        const restored = mergeCodexAttachments(sentAttachments, current);
        const retainedPaths = new Set(restored.map((attachment) => attachment.path.toLowerCase()));
        for (const attachment of current) {
          if (!retainedPaths.has(attachment.path.toLowerCase()) && attachment.previewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(attachment.previewUrl);
          }
        }
        return restored;
      });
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

  async function updateSettings(patch: CodexGuiSettingsPatch) {
    if (!session || session.activeTurnId || settingsBusy) return;
    setSettingsBusy(true);
    setCommandNotice(null);
    try {
      await window.mekan.codexGui.updateSettings(paneId, patch);
    } catch (error) {
      setCommandNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function executeSlashCommand(value: string): Promise<boolean> {
    const parsed = parseCodexSlashCommand(value);
    if (!parsed || !session?.controls) return false;
    const controls = session.controls;
    const argument = parsed.argument.toLowerCase();
    setCommandNotice(null);

    if (!isCodexSlashCommandAvailable(parsed.command, Boolean(session.activeTurnId))) {
      setCommandNotice(`/${parsed.command} is unavailable while Codex is working.`);
      return true;
    }

    try {
      switch (parsed.command) {
        case 'model': {
          if (!argument) {
            setInput('/model ');
            setTimeout(() => textareaRef.current?.focus(), 0);
            return true;
          }
          const model = controls.models.find((candidate) =>
            [candidate.id, candidate.model, candidate.displayName]
              .some((name) => name.toLowerCase() === argument));
          if (!model) throw new Error(`Unknown model: ${parsed.argument}`);
          await updateSettings({ model: model.model });
          break;
        }
        case 'reasoning':
          if (!argument) {
            setInput('/reasoning ');
            setTimeout(() => textareaRef.current?.focus(), 0);
            return true;
          }
          await updateSettings({ effort: argument });
          break;
        case 'permissions':
          if (!argument) {
            setInput('/permissions ');
            setTimeout(() => textareaRef.current?.focus(), 0);
            return true;
          }
          await updateSettings({
            permission: resolveCodexPermissionArgument(parsed.argument, controls.permissions),
          });
          break;
        case 'plan':
          await updateSettings({
            collaborationMode: argument === 'off' || argument === 'default'
              ? 'default'
              : argument === 'on' || argument === 'plan'
                ? 'plan'
                : controls.collaborationMode === 'plan' ? 'default' : 'plan',
          });
          break;
        case 'personality':
          if (!argument) {
            setInput('/personality ');
            setTimeout(() => textareaRef.current?.focus(), 0);
            return true;
          }
          if (!['none', 'friendly', 'pragmatic'].includes(argument)) {
            setCommandNotice('Choose a personality: none, friendly, or pragmatic.');
            return true;
          }
          await updateSettings({ personality: argument as 'none' | 'friendly' | 'pragmatic' });
          break;
        case 'fast': {
          const model = selectedCodexModel(controls);
          const fastTier = model?.serviceTiers[0];
          if (!fastTier) throw new Error('Fast mode is unavailable for the selected model');
          await updateSettings({
            serviceTier: argument === 'off' || (!argument && controls.serviceTier) ? null : fastTier.id,
          });
          break;
        }
        case 'review':
          await window.mekan.codexGui.runAction(paneId, 'review');
          break;
        case 'compact':
          await window.mekan.codexGui.runAction(paneId, 'compact');
          break;
        case 'new':
          await handleRestart();
          break;
        case 'status': {
          const status = await window.mekan.codexGui.status(paneId);
          setCommandNotice([
            status.model,
            status.effort ?? 'default reasoning',
            formatCodexPermission(status.permission ?? 'default permissions'),
            status.collaborationMode === 'plan' ? 'Plan' : 'Chat',
            status.serviceTier ? 'Fast' : 'Standard',
          ].join(' · '));
          return true;
        }
      }
      setInput('');
      return true;
    } catch (error) {
      setCommandNotice(error instanceof Error ? error.message : String(error));
      return true;
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault();
      setInput(applyCodexComposerNewline(event.currentTarget, input));
      return;
    }
    if (shouldSubmitCodexMessage(event)) {
      event.preventDefault();
      if (input.trimStart().startsWith('/')) {
        void executeSlashCommand(input).then((handled) => {
          if (!handled) setCommandNotice(`Unknown command: ${input.trim().split(/\s+/)[0]}`);
        });
        return;
      }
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
  const composerAvailable = session.connection === 'ready' || session.connection === 'running';
  const canSend = composerAvailable
    && (input.trim().length > 0 || attachments.length > 0);
  const controls = session.controls;
  const activeModel = controls ? selectedCodexModel(controls) : null;
  const controlsDisabled = !composerAvailable || Boolean(session.activeTurnId) || settingsBusy;
  const slashSuggestions = getCodexSlashSuggestions(input)
    .filter((command) => isCodexSlashCommandAvailable(command.name.slice(1), Boolean(session.activeTurnId)));
  const slashParts = input.trimStart().match(/^\/(model|reasoning|permissions|personality)\s+(.*)$/i);
  const slashValueSuggestions = slashParts && controls
    ? (() => {
        const command = slashParts[1].toLowerCase();
        const query = slashParts[2].trim().toLowerCase();
        if (command === 'model') {
          return controls.models
            .filter((model) => `${model.model} ${model.displayName}`.toLowerCase().includes(query))
            .map((model) => ({ label: model.displayName, value: `/model ${model.model}`, description: model.description }));
        }
        if (command === 'reasoning') {
          return (activeModel?.supportedReasoningEfforts ?? [])
            .filter((option) => option.reasoningEffort.toLowerCase().includes(query))
            .map((option) => ({ label: option.reasoningEffort, value: `/reasoning ${option.reasoningEffort}`, description: option.description }));
        }
        if (command === 'permissions') {
          return controls.permissions
            .filter((permission) => permission.allowed && `${permission.id} ${formatCodexPermission(permission.id)}`.toLowerCase().includes(query))
            .map((permission) => ({ label: formatCodexPermission(permission.id), value: `/permissions ${permission.id}`, description: permission.description ?? '' }));
        }
        return ['none', 'friendly', 'pragmatic']
          .filter((personality) => personality.includes(query))
          .map((personality) => ({ label: personality, value: `/personality ${personality}`, description: '' }));
      })()
    : [];

  function handlePaneClick(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target instanceof Element ? event.target : null;
    const selectedText = window.getSelection()?.toString() ?? '';
    if (composerAvailable && shouldFocusCodexComposer(target, selectedText)) {
      textareaRef.current?.focus();
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" onClick={handlePaneClick}>
      <div
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
      >
        {session.timelineOrder.length === 0 && !session.error && (
          <div className="flex h-full items-center justify-center text-center text-sm text-zinc-600">
            <div>
              <div className="mb-1 text-lg">Codex GUI</div>
              <div className="text-xs" role={session.connection === 'starting' ? 'status' : undefined}>
                {session.connection === 'starting'
                  ? 'Starting Codex and connecting tools…'
                  : 'Send a message to start'}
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
          <div role="alert" className="my-2 break-words rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {session.error}
          </div>
        )}
        {session.notice && (
          <div role="status" className="my-2 break-words rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-300/80">
            {session.notice}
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

      <div
        className="flex-shrink-0 border-t border-border bg-surface-1 px-3 py-2"
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
      >
        {disconnected && (
          <button
            type="button"
            onClick={() => void handleRestart()}
            className="mb-2 w-full rounded-lg bg-accent/20 px-3 py-2 text-xs font-medium text-accent hover:bg-accent/30"
          >
            Start new conversation
          </button>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {attachments.map((attachment) => (
              <div key={attachment.path} className="group relative h-14 w-14 overflow-hidden rounded-md border border-border bg-surface-2">
                {attachment.previewUrl ? (
                  <img src={attachment.previewUrl} alt={attachment.name} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full items-center justify-center px-1 text-center text-xxs text-zinc-500">Image</div>
                )}
                <button
                  type="button"
                  onClick={() => removeAttachment(attachment.path)}
                  title={`Remove ${attachment.name}`}
                  className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-xs text-white opacity-80 hover:opacity-100"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {commandNotice && (
          <div role="status" className="mb-2 rounded-md border border-border bg-surface-2 px-2.5 py-1.5 text-xs text-zinc-400">
            {commandNotice}
          </div>
        )}
        {controls && controls.models.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Collaboration mode"
              title="Collaboration mode"
              value={controls.collaborationMode}
              disabled={controlsDisabled}
              onChange={(event) => void updateSettings({
                collaborationMode: event.target.value as 'default' | 'plan',
              })}
              className="max-w-24 rounded-md border border-border bg-surface-2 px-2 py-1 text-xxs text-zinc-300 outline-none disabled:opacity-40"
            >
              {controls.collaborationModes.map((mode) => (
                <option key={mode.mode} value={mode.mode}>{mode.mode === 'default' ? 'Chat' : mode.name}</option>
              ))}
            </select>
            <select
              aria-label="Model"
              title="Model"
              value={controls.model}
              disabled={controlsDisabled}
              onChange={(event) => void updateSettings({ model: event.target.value })}
              className="max-w-40 rounded-md border border-border bg-surface-2 px-2 py-1 text-xxs text-zinc-300 outline-none disabled:opacity-40"
            >
              {controls.models.map((model) => (
                <option key={model.id} value={model.model}>{model.displayName}</option>
              ))}
            </select>
            <select
              aria-label="Reasoning effort"
              title="Reasoning effort"
              value={controls.effort ?? ''}
              disabled={controlsDisabled}
              onChange={(event) => void updateSettings({ effort: event.target.value })}
              className="max-w-28 rounded-md border border-border bg-surface-2 px-2 py-1 text-xxs capitalize text-zinc-300 outline-none disabled:opacity-40"
            >
              {(activeModel?.supportedReasoningEfforts ?? []).map((option) => (
                <option key={option.reasoningEffort} value={option.reasoningEffort}>
                  {option.reasoningEffort}
                </option>
              ))}
            </select>
            <select
              aria-label="Permissions"
              title="Permissions"
              value={controls.permission ?? ''}
              disabled={controlsDisabled}
              onChange={(event) => void updateSettings({ permission: event.target.value })}
              className="max-w-40 rounded-md border border-border bg-surface-2 px-2 py-1 text-xxs text-zinc-300 outline-none disabled:opacity-40"
            >
              {controls.permissions.filter((permission) => permission.allowed).map((permission) => (
                <option key={permission.id} value={permission.id}>{formatCodexPermission(permission.id)}</option>
              ))}
            </select>
            {activeModel?.supportsPersonality && (
              <select
                aria-label="Personality"
                title="Personality"
                value={controls.personality ?? 'none'}
                disabled={controlsDisabled}
                onChange={(event) => void updateSettings({
                  personality: event.target.value as 'none' | 'friendly' | 'pragmatic',
                })}
                className="max-w-28 rounded-md border border-border bg-surface-2 px-2 py-1 text-xxs capitalize text-zinc-300 outline-none disabled:opacity-40"
              >
                <option value="none">Default</option>
                <option value="friendly">Friendly</option>
                <option value="pragmatic">Pragmatic</option>
              </select>
            )}
            {(activeModel?.serviceTiers.length ?? 0) > 0 && (
              <select
                aria-label="Response speed"
                title="Response speed"
                value={controls.serviceTier ?? ''}
                disabled={controlsDisabled}
                onChange={(event) => void updateSettings({ serviceTier: event.target.value || null })}
                className="max-w-24 rounded-md border border-border bg-surface-2 px-2 py-1 text-xxs text-zinc-300 outline-none disabled:opacity-40"
              >
                <option value="">Standard</option>
                {activeModel?.serviceTiers.map((tier) => (
                  <option key={tier.id} value={tier.id}>{tier.name}</option>
                ))}
              </select>
            )}
          </div>
        )}
        <div className="relative flex items-end gap-2">
          {(slashSuggestions.length > 0 || slashValueSuggestions.length > 0) && composerAvailable && (
            <div className="absolute bottom-[calc(100%+6px)] left-16 z-20 max-h-64 w-[min(28rem,calc(100%-4rem))] overflow-y-auto rounded-lg border border-border bg-surface-2 p-1 shadow-xl">
              {slashSuggestions.map((command) => (
                <button
                  key={command.name}
                  type="button"
                  className="flex w-full items-start gap-3 rounded-md px-2.5 py-2 text-left hover:bg-surface-3"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (['/model', '/reasoning', '/permissions', '/personality'].includes(command.name)) {
                      setInput(`${command.name} `);
                      textareaRef.current?.focus();
                    } else {
                      void executeSlashCommand(command.name);
                    }
                  }}
                >
                  <span className="w-24 flex-shrink-0 text-xs font-medium text-accent">{command.name}</span>
                  <span className="text-xs text-zinc-500">{command.description}</span>
                </button>
              ))}
              {slashValueSuggestions.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className="flex w-full items-start gap-3 rounded-md px-2.5 py-2 text-left hover:bg-surface-3"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void executeSlashCommand(item.value)}
                >
                  <span className="w-32 flex-shrink-0 truncate text-xs font-medium text-accent">{item.label}</span>
                  <span className="line-clamp-2 text-xs text-zinc-500">{item.description}</span>
                </button>
              ))}
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(event) => {
              if (event.target.files) addImageFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={!composerAvailable}
            onClick={() => fileInputRef.current?.click()}
            title="Attach images"
            aria-label="Attach images"
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-surface-2 hover:text-zinc-300 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M13.5 7.5 8 13a3.5 3.5 0 0 1-5-5l6-6a2.5 2.5 0 0 1 3.5 3.5l-6 6a1.5 1.5 0 0 1-2-2l5.5-5.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <VoiceButton
            terminalId={paneId}
            variant="composer"
            disabled={!composerAvailable}
            onResult={(text) => {
              setInput((current) => appendCodexDictation(current, text));
              setTimeout(() => {
                if (textareaRef.current) {
                  resizeCodexComposer(textareaRef.current);
                  textareaRef.current.focus();
                }
              }, 0);
            }}
          />
          <textarea
            ref={textareaRef}
            value={input}
            disabled={!composerAvailable}
            onChange={(event) => {
              setInput(event.target.value);
              resizeCodexComposer(event.target);
            }}
            onKeyDown={handleKeyDown}
            onPaste={(event) => void handlePaste(event)}
            placeholder={disconnected
              ? 'Start a new conversation to continue'
              : session.activeTurnId ? 'Guide the active turn…' : 'Message Codex GUI…'}
            spellCheck={false}
            rows={1}
            className="flex-1 resize-none rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-zinc-200 outline-none transition-colors placeholder:text-zinc-600 focus:border-accent/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <button
            type="button"
            disabled={!canSend}
            onClick={() => void handleSend()}
            title={session.activeTurnId ? 'Guide active turn (Enter)' : 'Send (Enter)'}
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-accent/20 text-accent transition-colors hover:bg-accent/30 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M1 6h10M7 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {session.activeTurnId && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              title="Cancel current turn"
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30"
            >
              <span className="h-2.5 w-2.5 rounded-sm bg-current" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
