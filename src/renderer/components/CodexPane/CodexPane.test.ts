import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AgentMarkdown from '../AgentMarkdown/AgentMarkdown';
import CodexActivityGroup from './CodexActivityGroup';
import CodexPane from './CodexPane';
import CodexRequestCard from './CodexRequestCard';
import { createCodexGuiSession, useCodexGuiStore } from '../../stores/codex-gui';

describe('Codex activity rendering', () => {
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
