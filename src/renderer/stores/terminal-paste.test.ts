import { describe, expect, it } from 'vitest';
import { prepareCodexPaste, routeTerminalPaste } from './terminal-paste';

describe('prepareCodexPaste', () => {
  it('wraps single-line and multiline clipboard text as one bracketed paste event', () => {
    expect(prepareCodexPaste('one line')).toBe('\x1b[200~one line\x1b[201~');
    expect(prepareCodexPaste('first\nsecond')).toBe('\x1b[200~first\rsecond\x1b[201~');
    expect(prepareCodexPaste('first\r\nsecond')).toBe('\x1b[200~first\rsecond\x1b[201~');
  });
});

describe('routeTerminalPaste', () => {
  it('writes one protected Codex payload and records it as user input', () => {
    const actions: string[] = [];

    routeTerminalPaste('first\nsecond', 'codex', {
      write: (data) => actions.push(`write:${data}`),
      paste: (data) => actions.push(`paste:${data}`),
      recordUserInput: () => actions.push('record-user-input'),
    });

    expect(actions).toEqual([
      'write:\x1b[200~first\rsecond\x1b[201~',
      'record-user-input',
    ]);
  });

  it('leaves non-Codex paste routing to xterm', () => {
    const actions: string[] = [];

    routeTerminalPaste('first\nsecond', 'pwsh', {
      write: (data) => actions.push(`write:${data}`),
      paste: (data) => actions.push(`paste:${data}`),
      recordUserInput: () => actions.push('record-user-input'),
    });

    expect(actions).toEqual(['paste:first\nsecond']);
  });
});
