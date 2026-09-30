import { describe, expect, it } from 'vitest';
import { getTerminalShortcutInput } from './terminal-key-input';

it('forwards Ctrl+Shift+L as a native clear/redraw request', () => {
  expect(getTerminalShortcutInput({
    type: 'keydown', ctrlKey: true, shiftKey: true, key: 'L',
  })).toBe('\x0c');
  expect(getTerminalShortcutInput({
    type: 'keydown', ctrlKey: true, shiftKey: true, altKey: true, key: 'L',
  })).toBeNull();
});

describe('getTerminalShortcutInput', () => {
  it('encodes Ctrl+Enter as the legacy Alt+Enter sequence accepted by Codex', () => {
    expect(getTerminalShortcutInput({
      type: 'keydown',
      ctrlKey: true,
      key: 'Enter',
    })).toBe('\x1b\r');
  });

  it('does not intercept keyup or unrelated keyboard input', () => {
    expect(getTerminalShortcutInput({
      type: 'keyup',
      ctrlKey: true,
      key: 'Enter',
    })).toBeNull();
    expect(getTerminalShortcutInput({
      type: 'keydown',
      ctrlKey: false,
      key: 'Enter',
    })).toBeNull();
  });
});
