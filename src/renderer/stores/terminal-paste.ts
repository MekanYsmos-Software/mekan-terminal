import type { ShellType } from '@shared/types';

const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';

interface TerminalPasteActions {
  write(data: string): void;
  paste(data: string): void;
  recordUserInput(): void;
}

export function prepareCodexPaste(text: string): string {
  const normalized = text.replace(/\r?\n/g, '\r');
  return `${BRACKETED_PASTE_START}${normalized}${BRACKETED_PASTE_END}`;
}

export function routeTerminalPaste(
  text: string,
  shell: ShellType | undefined,
  actions: TerminalPasteActions,
): void {
  if (shell === 'codex') {
    actions.write(prepareCodexPaste(text));
    actions.recordUserInput();
    return;
  }
  actions.paste(text);
}
