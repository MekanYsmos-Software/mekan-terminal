import { describe, expect, it } from 'vitest';
import { createTerminalLinkHandler } from './terminal-link-handler';

describe('createTerminalLinkHandler', () => {
  it('routes an OSC 8 hyperlink through the external opener', () => {
    const opened: string[] = [];
    const handler = createTerminalLinkHandler((url) => {
      opened.push(url);
    });

    handler.activate(
      {} as MouseEvent,
      'https://platform.openai.com/docs',
      { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
    );

    expect(opened).toEqual(['https://platform.openai.com/docs']);
  });
});
