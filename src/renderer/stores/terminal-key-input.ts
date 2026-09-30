export interface TerminalShortcutEvent {
  type: string;
  ctrlKey: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  key: string;
}

export function getTerminalShortcutInput(event: TerminalShortcutEvent): string | null {
  if (event.type === 'keydown' && event.ctrlKey && event.shiftKey
    && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'l') {
    return '\x0c';
  }
  if (event.type === 'keydown' && event.ctrlKey && event.key === 'Enter') {
    return '\x1b\r';
  }
  return null;
}
