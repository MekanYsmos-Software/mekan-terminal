import { afterEach, describe, expect, it, vi } from 'vitest';

// Exercise xterm's real parser and buffer without opening a browser renderer.
vi.hoisted(() => {
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
});

import { createTerminalEmulator } from './terminal-emulator';
import type { Terminal } from 'xterm';
import { handleTerminalRedraw } from './terminal-redraw';

const terminals: Terminal[] = [];
function createTerminal(cols: number) {
  const terminal = createTerminalEmulator({ cols, rows: 4 });
  terminals.push(terminal);
  return terminal;
}
function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve));
}

afterEach(() => {
  for (const terminal of terminals.splice(0)) terminal.dispose();
});

describe('terminal character widths', () => {
  it.each(['\u2705', '\u{1f680}', '\u{1f9ea}'])(
    'wraps text after a two-cell %s at the pane edge',
    async (emoji) => {
      const terminal = createTerminal(10);
      await write(terminal, `12345678${emoji}X`);

      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe(`12345678${emoji}`);
      expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('X');
      expect(terminal.buffer.active.cursorX).toBe(1);
      expect(terminal.buffer.active.cursorY).toBe(1);
    },
  );

  it('keeps a following line aligned after narrowing emoji output and redrawing', async () => {
    const terminal = createTerminal(12);
    await write(terminal, '12345678\u2705XY\r\nold prompt');
    terminal.resize(10, 4);
    await write(terminal, '\x1b[3;1H\x1b[2Knew prompt');

    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('12345678\u2705');
    expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe('XY');
    expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('new prompt');
  });
});

describe('Claude redraw shortcut', () => {
  const key = (overrides = {}) => ({
    type: 'keydown', key: 'l', ctrlKey: true, shiftKey: false,
    altKey: false, metaKey: false, preventDefault: vi.fn(), ...overrides,
  });

  it('repaints without modifying the buffer, cursor, scrollback, or sending input', async () => {
    const terminal = createTerminal(20);
    await write(terminal, 'history\r\nline 1\r\nline 2\r\nline 3\r\nprompt');
    terminal.scrollToTop();
    const snapshot = () => ({
      lines: Array.from({ length: terminal.buffer.active.length }, (_, i) =>
        terminal.buffer.active.getLine(i)?.translateToString()),
      base: terminal.buffer.active.baseY, viewport: terminal.buffer.active.viewportY,
      x: terminal.buffer.active.cursorX, y: terminal.buffer.active.cursorY,
    });
    const before = snapshot();
    const input = vi.fn();
    terminal.onData(input);
    // No browser renderer is attached in this test; spy on the paint boundary.
    const refresh = vi.spyOn(terminal, 'refresh');
    const event = key();

    expect(handleTerminalRedraw(event, terminal, true)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledWith(0, 3);
    expect(snapshot()).toEqual(before);
    expect(input).not.toHaveBeenCalled();
  });

  it('preserves native Ctrl+L for shells and Ctrl+Shift+L for Claude', () => {
    const terminal = createTerminal(20);
    for (const [event, isClaude] of [
      [key(), false],
      [key({ shiftKey: true }), true],
      [key({ altKey: true }), true],
      [key({ metaKey: true }), true],
      [key({ ctrlKey: false }), true],
      [key({ key: 'c' }), true],
    ] as const) {
      expect(handleTerminalRedraw(event, terminal, isClaude)).toBe(false);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  });

  it('consumes keypress and keyup without repainting again', () => {
    const terminal = createTerminal(20);
    const refresh = vi.spyOn(terminal, 'refresh');
    for (const type of ['keypress', 'keyup']) {
      expect(handleTerminalRedraw(key({ type }), terminal, true)).toBe(true);
    }
    expect(refresh).not.toHaveBeenCalled();
  });
});
