import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AgentMarkdown from '../AgentMarkdown/AgentMarkdown';
import CodexActivityGroup from './CodexActivityGroup';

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
