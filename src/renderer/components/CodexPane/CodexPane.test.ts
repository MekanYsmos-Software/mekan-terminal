import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AgentMarkdown from '../AgentMarkdown/AgentMarkdown';
import CodexActivityGroup from './CodexActivityGroup';
import CodexPane, { shouldSubmitCodexMessage } from './CodexPane';
import * as CodexPaneModule from './CodexPane';
import CodexRequestCard from './CodexRequestCard';
import CodexTimeline from './CodexTimeline';
import { createCodexGuiSession, useCodexGuiStore } from '../../stores/codex-gui';

describe('Codex activity rendering', () => {
  it('renders an attached image preview inside the user message bubble', () => {
    const session = createCodexGuiSession();
    session.timelineOrder = [{ kind: 'item', id: 'user-image' }];
    session.items['user-image'] = {
      id: 'user-image',
      turnId: 'turn-1',
      kind: 'user',
      status: 'completed',
      text: 'What is shown?',
      images: [{
        path: 'C:\\Project\\screen.png',
        name: 'screen.png',
        previewUrl: 'data:image/png;base64,c2NyZWVu',
      }],
    };

    const html = renderToStaticMarkup(createElement(CodexTimeline, {
      session,
      renderRequest: () => null,
    }));

    expect(html).toContain('<img');
    expect(html).toContain('src="data:image/png;base64,c2NyZWVu"');
    expect(html).toContain('alt="screen.png"');
  });

  it('does not render legacy queue badges on user messages', () => {
    const session = createCodexGuiSession();
    session.timelineOrder = [{ kind: 'item', id: 'user-queued' }];
    session.items['user-queued'] = {
      id: 'user-queued', turnId: '', kind: 'user', status: 'completed',
      text: 'Run this next', images: [], queued: true,
    } as never;

    const html = renderToStaticMarkup(createElement(CodexTimeline, {
      session,
      renderRequest: () => null,
    }));

    expect(html).not.toContain('Queued');
  });

  it('labels a rejected user message that could not be sent', () => {
    const session = createCodexGuiSession();
    session.timelineOrder = [{ kind: 'item', id: 'user-failed' }];
    session.items['user-failed'] = {
      id: 'user-failed', turnId: '', kind: 'user', status: 'failed',
      text: 'Run this next', images: [],
    };

    const html = renderToStaticMarkup(createElement(CodexTimeline, {
      session,
      renderRequest: () => null,
    }));

    expect(html).toContain('Not sent');
  });

  it('renders command groups collapsed without leaking output', () => {
    const html = renderToStaticMarkup(createElement(CodexActivityGroup, {
      node: {
        kind: 'command-group', label: 'Ran 2 commands', failed: false,
        items: [
          {
            id: '1', turnId: 't', kind: 'command', status: 'completed',
            command: 'npm test', cwd: 'C:\\Project', output: 'secret output', exitCode: 0, durationMs: 50,
          },
          {
            id: '2', turnId: 't', kind: 'command', status: 'completed',
            command: 'npm run build', cwd: 'C:\\Project', output: '', exitCode: 0, durationMs: 100,
          },
        ],
      },
    }));
    expect(html).toContain('Ran 2 commands');
    expect(html).not.toContain('secret output');
  });

  it('shows the command in a collapsed single-command header', () => {
    const html = renderToStaticMarkup(createElement(CodexActivityGroup, {
      node: {
        kind: 'command-group', label: 'Ran command', failed: false,
        items: [{
          id: '1', turnId: 't', kind: 'command', status: 'completed',
          command: 'npm test -- CodexPane.test.ts', cwd: 'C:\\Project', output: '', exitCode: 0, durationMs: 50,
        }],
      },
    }));

    expect(html).toContain('Ran command');
    expect(html).toContain('npm test -- CodexPane.test.ts');
    expect(html).toContain('title="npm test -- CodexPane.test.ts"');
  });

  it('shows complete colorized file diffs immediately', () => {
    const html = renderToStaticMarkup(createElement(CodexActivityGroup, {
      node: {
        kind: 'file-group', label: 'Changed file', failed: false,
        items: [{
          id: 'file-1', turnId: 't', kind: 'file-change', status: 'completed',
          changes: [{
            path: 'src/example.ts', kind: 'update',
            diff: 'diff --git a/src/example.ts b/src/example.ts\n@@ -1,2 +1,2 @@\n-old value\n+new value\n unchanged',
          }],
        }],
      },
    }));

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('src/example.ts');
    expect(html).toContain('old value');
    expect(html).toContain('new value');
    expect(html).toContain('data-diff-line="hunk"');
    expect(html).toContain('data-diff-line="deletion"');
    expect(html).toContain('data-diff-line="addition"');
    expect(html).toMatch(/data-diff-line="metadata" class="[^"]*text-zinc-500/);
    expect(html).not.toContain('max-h-60');
  });

  it('hides completed reasoning from the timeline', () => {
    const session = createCodexGuiSession();
    session.timelineOrder = [{ kind: 'item', id: 'reasoning-complete' }];
    session.items['reasoning-complete'] = {
      id: 'reasoning-complete', turnId: 'turn-1', kind: 'reasoning',
      status: 'completed', summary: 'Internal reasoning that should be gone',
    };

    const html = renderToStaticMarkup(createElement(CodexTimeline, {
      session,
      renderRequest: () => null,
    }));

    expect(html).not.toContain('Thought process');
    expect(html).not.toContain('Internal reasoning that should be gone');
  });

  it('shows compact feedback while reasoning is active', () => {
    const session = createCodexGuiSession();
    session.timelineOrder = [{ kind: 'item', id: 'reasoning-active' }];
    session.items['reasoning-active'] = {
      id: 'reasoning-active', turnId: 'turn-1', kind: 'reasoning',
      status: 'in-progress', summary: 'Internal reasoning that should stay hidden',
    };

    const html = renderToStaticMarkup(createElement(CodexTimeline, {
      session,
      renderRequest: () => null,
    }));

    expect(html).toContain('Thinking…');
    expect(html).not.toContain('Internal reasoning that should stay hidden');
  });

  it('marks a failed collapsed group', () => {
    const html = renderToStaticMarkup(createElement(CodexActivityGroup, {
      node: { kind: 'command-group', label: 'Ran command', failed: true, items: [] },
    }));
    expect(html).toContain('data-failed="true"');
  });

  it('keeps raw model HTML inert', () => {
    const html = renderToStaticMarkup(createElement(AgentMarkdown, {
      children: '<script>alert("unsafe")</script>',
    }));
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('Codex request cards', () => {
  it('renders explicit command approval actions', () => {
    const html = renderToStaticMarkup(createElement(CodexRequestCard, {
      request: {
        kind: 'command-approval', requestId: '7', itemId: 'cmd', command: 'npm publish',
        cwd: 'C:\\Project', reason: 'External write', resolved: false,
      },
      onRespond: () => undefined,
    }));
    expect(html).toContain('npm publish');
    expect(html).toContain('Allow once');
    expect(html).toContain('Allow for session');
    expect(html).toContain('Decline');
  });

  it('disables resolved request controls', () => {
    const html = renderToStaticMarkup(createElement(CodexRequestCard, {
      request: {
        kind: 'file-approval', requestId: '8', itemId: 'file',
        reason: null, grantRoot: null, resolved: true,
      },
      onRespond: () => undefined,
    }));
    expect(html).toContain('disabled');
    expect(html).toContain('Resolved');
  });

  it('renders secret user input as a password field', () => {
    const html = renderToStaticMarkup(createElement(CodexRequestCard, {
      request: {
        kind: 'user-input', requestId: '9', itemId: 'question', resolved: false,
        questions: [{
          id: 'token', header: 'Token', question: 'Enter token',
          isOther: false, isSecret: true, options: null,
        }],
      },
      onRespond: () => undefined,
    }));
    expect(html).toContain('Enter token');
    expect(html).toContain('type="password"');
  });

  it('renders URL elicitation actions without embedding the remote page', () => {
    const html = renderToStaticMarkup(createElement(CodexRequestCard, {
      request: {
        kind: 'mcp-elicitation', requestId: '10', serverName: 'example',
        mode: 'url', message: 'Sign in', schema: null, url: 'https://example.com/login', resolved: false,
      },
      onRespond: () => undefined,
    }));
    expect(html).toContain('Open link');
    expect(html).toContain('Done');
    expect(html).toContain('Decline');
    expect(html).toContain('Cancel');
    expect(html).not.toContain('<iframe');
  });
});

describe('Codex pane state', () => {
  it('fits below the terminal header without clipping the composer', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-layout'] = { ...createCodexGuiSession(), connection: 'ready' };
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-layout' }));
      const rootClasses = html.match(/^<div class="([^"]+)"/)?.[1].split(' ') ?? [];

      expect(rootClasses).toContain('flex-1');
      expect(rootClasses).toContain('min-h-0');
      expect(rootClasses).not.toContain('h-full');
    } finally {
      delete initialSessions['pane-layout'];
    }
  });

  it('shows a neutral status while Codex and its tools are starting', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-starting'] = createCodexGuiSession();
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-starting' }));
      expect(html).toContain('Starting Codex and connecting tools…');
      expect(html).toContain('role="status"');
    } finally {
      delete initialSessions['pane-starting'];
    }
  });

  it('renders a non-fatal app-server notice as status instead of an error alert', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-notice'] = {
      ...createCodexGuiSession(),
      connection: 'ready',
      notice: 'A tool is still connecting',
    };
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-notice' }));
      expect(html).toContain('A tool is still connecting');
      expect(html).toContain('role="status"');
      expect(html).not.toContain('role="alert"');
    } finally {
      delete initialSessions['pane-notice'];
    }
  });

  it('keeps the composer available and offers guidance during an active turn', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-running'] = {
      ...createCodexGuiSession(),
      connection: 'running',
      activeTurnId: 'turn-1',
    };
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-running' }));
      const textarea = html.match(/<textarea[^>]*>/)?.[0];
      expect(textarea).toBeDefined();
      expect(textarea).not.toMatch(/\sdisabled(?:=|\s|>)/);
      expect(html).toContain('placeholder="Guide the active turn…"');
      expect(html).toContain('title="Guide active turn (Enter)"');
      expect(html).toContain('title="Cancel current turn"');
    } finally {
      delete initialSessions['pane-running'];
    }
  });

  it('appends native dictation to the draft without sending it', () => {
    const appendDictation = (CodexPaneModule as typeof CodexPaneModule & {
      appendCodexDictation?: (draft: string, phrase: string) => string;
    }).appendCodexDictation;

    expect(appendDictation?.('Review this', 'image')).toBe('Review this image ');
    expect(appendDictation?.('', 'Hello')).toBe('Hello ');
  });

  it('restores rejected guidance ahead of a newer draft with its attachments', () => {
    const restoreDraft = (CodexPaneModule as typeof CodexPaneModule & {
      restoreCodexDraft?: (submitted: string, current: string) => string;
    }).restoreCodexDraft;
    const mergeAttachments = (CodexPaneModule as typeof CodexPaneModule & {
      mergeCodexAttachments?: (
        submitted: Array<{ path: string; name: string; previewUrl?: string }>,
        current: Array<{ path: string; name: string; previewUrl?: string }>,
      ) => Array<{ path: string; name: string; previewUrl?: string }>;
    }).mergeCodexAttachments;

    expect(restoreDraft?.('Focus on the pane bug', 'Also check scrolling'))
      .toBe('Focus on the pane bug\nAlso check scrolling');
    expect(mergeAttachments?.(
      [{ path: 'C:\\Project\\pane.png', name: 'pane.png', previewUrl: 'blob:pane' }],
      [
        { path: 'c:\\project\\PANE.png', name: 'duplicate.png' },
        { path: 'C:\\Project\\other.png', name: 'other.png' },
      ],
    )).toEqual([
      { path: 'C:\\Project\\pane.png', name: 'pane.png', previewUrl: 'blob:pane' },
      { path: 'C:\\Project\\other.png', name: 'other.png' },
    ]);
  });

  it('submits on Enter but keeps Ctrl+Enter and Shift+Enter for new lines', () => {
    expect(shouldSubmitCodexMessage({ key: 'Enter', shiftKey: false, ctrlKey: false })).toBe(true);
    expect(shouldSubmitCodexMessage({ key: 'Enter', shiftKey: true, ctrlKey: false })).toBe(false);
    expect(shouldSubmitCodexMessage({ key: 'Enter', shiftKey: false, ctrlKey: true })).toBe(false);
  });

  it('inserts a Ctrl+Enter newline at the current selection', () => {
    const insertNewline = (CodexPaneModule as typeof CodexPaneModule & {
      insertCodexComposerNewline?: (
        draft: string,
        selectionStart: number,
        selectionEnd: number,
      ) => { value: string; cursor: number };
    }).insertCodexComposerNewline;

    expect(insertNewline?.('firstsecond', 5, 5)).toEqual({ value: 'first\nsecond', cursor: 6 });
    expect(insertNewline?.('first REMOVE second', 6, 12)).toEqual({ value: 'first \n second', cursor: 7 });
  });

  it('applies a Ctrl+Enter newline and resizes the composer immediately', () => {
    const applyNewline = (CodexPaneModule as typeof CodexPaneModule & {
      applyCodexComposerNewline?: (
        textarea: HTMLTextAreaElement,
        draft: string,
      ) => string;
    }).applyCodexComposerNewline;
    let selection: [number, number] | null = null;
    const textarea = {
      value: 'firstsecond',
      selectionStart: 5,
      selectionEnd: 5,
      scrollHeight: 48,
      style: { height: '32px' },
      setSelectionRange: (start: number, end: number) => { selection = [start, end]; },
    } as unknown as HTMLTextAreaElement;

    expect(applyNewline?.(textarea, 'firstsecond')).toBe('first\nsecond');
    expect(textarea.value).toBe('first\nsecond');
    expect(textarea.style.height).toBe('48px');
    expect(selection).toEqual([6, 6]);
  });

  it('focuses the composer for a plain pane click', () => {
    const shouldFocus = (CodexPaneModule as typeof CodexPaneModule & {
      shouldFocusCodexComposer?: (
        target: { closest(selector: string): unknown } | null,
        selectedText: string,
      ) => boolean;
    }).shouldFocusCodexComposer;

    expect(shouldFocus?.({ closest: () => null }, '')).toBe(true);
  });

  it('does not steal focus from controls or selected text', () => {
    const shouldFocus = (CodexPaneModule as typeof CodexPaneModule & {
      shouldFocusCodexComposer?: (
        target: { closest(selector: string): unknown } | null,
        selectedText: string,
      ) => boolean;
    }).shouldFocusCodexComposer;

    expect(shouldFocus?.({ closest: () => ({}) }, '')).toBe(false);
    expect(shouldFocus?.({ closest: () => null }, 'selected output')).toBe(false);
  });

  it('positions restored conversations instantly before using smooth auto-scroll', () => {
    const autoScrollMode = (CodexPaneModule as typeof CodexPaneModule & {
      codexAutoScrollMode?: (positioned: boolean, userScrolled: boolean) => 'instant' | 'smooth' | 'none';
    }).codexAutoScrollMode;

    expect(autoScrollMode?.(false, false)).toBe('instant');
    expect(autoScrollMode?.(true, false)).toBe('smooth');
    expect(autoScrollMode?.(true, true)).toBe('none');
  });

  it('renders image paste, drop, and file-picker affordances', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-ready'] = { ...createCodexGuiSession(), connection: 'ready' };
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-ready' }));
      expect(html).toContain('Attach images');
      expect(html).toContain('accept="image/*"');
      expect(html).toContain('multiple=""');
      expect(html).not.toContain('Paste or drop images');
      expect(html).toContain('Dictate voice into this message');
      expect(html).toMatch(/spellcheck="false"/i);
    } finally {
      delete initialSessions['pane-ready'];
    }
  });

  it('renders model, reasoning, collaboration, and bypass permission controls', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-controls'] = {
      ...createCodexGuiSession(),
      connection: 'ready',
      controls: {
        model: 'gpt-5.6-sol', effort: 'high', permission: ':danger-full-access',
        approvalPolicy: 'never', sandbox: 'dangerFullAccess', collaborationMode: 'default',
        personality: null, serviceTier: null,
        models: [{
          id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol',
          description: 'Flagship coding model', supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'Faster' },
            { reasoningEffort: 'high', description: 'Deeper' },
          ], defaultReasoningEffort: 'low', supportsPersonality: false,
          serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Faster responses' }],
          defaultServiceTier: null, isDefault: true,
        }],
        permissions: [
          { id: ':workspace', description: null, allowed: true },
          { id: ':danger-full-access', description: null, allowed: true },
        ],
        collaborationModes: [
          { name: 'Plan', mode: 'plan', model: null, reasoningEffort: 'medium' },
          { name: 'Default', mode: 'default', model: null, reasoningEffort: null },
        ],
      },
    } as never;
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-controls' }));
      expect(html).toContain('aria-label="Collaboration mode"');
      expect(html).toContain('aria-label="Model"');
      expect(html).toContain('aria-label="Reasoning effort"');
      expect(html).toContain('aria-label="Permissions"');
      expect(html).toContain('Full Access (Bypass)');
      expect(html).toContain('GPT-5.6-Sol');
    } finally {
      delete initialSessions['pane-controls'];
    }
  });

  it('parses slash commands and filters the command menu', () => {
    const module = CodexPaneModule as typeof CodexPaneModule & {
      parseCodexSlashCommand?: (input: string) => { command: string; argument: string } | null;
      getCodexSlashSuggestions?: (input: string) => Array<{ name: string }>;
      formatCodexPermission?: (id: string) => string;
      resolveCodexPermissionArgument?: (
        argument: string,
        permissions: Array<{ id: string }>,
      ) => string;
    };

    expect(module.parseCodexSlashCommand?.('/permissions bypass')).toEqual({
      command: 'permissions', argument: 'bypass',
    });
    expect(module.parseCodexSlashCommand?.('explain /model')).toBeNull();
    expect(module.getCodexSlashSuggestions?.('/rea').map((item) => item.name)).toEqual(['/reasoning']);
    expect(module.formatCodexPermission?.(':danger-full-access')).toBe('Full Access (Bypass)');
    expect(module.resolveCodexPermissionArgument?.('repo-safe', [{ id: 'repo-safe' }])).toBe('repo-safe');
    expect(module.resolveCodexPermissionArgument?.('bypass', [{ id: 'repo-safe' }]))
      .toBe(':danger-full-access');
  });

  it('locks settings and maintenance slash commands while a turn is active', () => {
    const available = (CodexPaneModule as typeof CodexPaneModule & {
      isCodexSlashCommandAvailable?: (command: string, activeTurn: boolean) => boolean;
    }).isCodexSlashCommandAvailable;

    expect(available?.('model', true)).toBe(false);
    expect(available?.('compact', true)).toBe(false);
    expect(available?.('status', true)).toBe(true);
    expect(available?.('new', true)).toBe(true);
    expect(available?.('model', false)).toBe(true);
  });

  it('disables the composer and offers a fresh conversation after disconnect', () => {
    const initialSessions = useCodexGuiStore.getInitialState().sessions;
    initialSessions['pane-1'] = {
      ...createCodexGuiSession(),
      connection: 'disconnected',
      error: 'Codex app-server exited unexpectedly.',
    };
    try {
      const html = renderToStaticMarkup(createElement(CodexPane, { paneId: 'pane-1' }));
      expect(html).toContain('Codex app-server exited unexpectedly.');
      expect(html).toContain('Start new conversation');
      expect(html).toContain('disabled');
    } finally {
      delete initialSessions['pane-1'];
    }
  });
});
