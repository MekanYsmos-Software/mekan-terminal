import type { Terminal } from 'xterm';

export function handleTerminalRedraw(
  event: Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'preventDefault'>,
  terminal: Terminal,
  isClaude: boolean,
): boolean {
  if (!isClaude || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey
    || event.key.toLowerCase() !== 'l') return false;

  event.preventDefault();
  if (event.type === 'keydown') {
    // Rebuild cached glyphs and repaint in place. Forwarding form feed would
    // invoke the application's clear, which can append a viewport to history.
    terminal.clearTextureAtlas();
    terminal.refresh(0, terminal.rows - 1);
  }
  return true;
}
