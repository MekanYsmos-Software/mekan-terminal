import { describe, expect, it, vi } from 'vitest';

vi.mock('./useTerminal', () => ({
  useTerminal: () => ({
    containerRef: { current: null },
    searchNext: () => undefined,
    searchPrev: () => undefined,
    searchClear: () => undefined,
  }),
}));
vi.mock('../../stores/terminal-monitor', () => ({ pasteToTerminal: () => undefined }));
vi.mock('../ClaudePane/ClaudePane', () => ({ default: () => null }));
vi.mock('../CodexPane/CodexPane', () => ({ default: () => null }));
vi.mock('../VoiceButton/VoiceButton', () => ({ default: () => null }));

import * as TerminalPaneModule from './TerminalPane';

describe('Terminal pane controls', () => {
  it('keeps controls visible for a Codex GUI pane in a multi-pane layout', () => {
    const shouldShow = (TerminalPaneModule as typeof TerminalPaneModule & {
      shouldShowTerminalPaneActions?: (
        hovered: boolean,
        editing: boolean,
        richChatPane: boolean,
        totalCount?: number,
      ) => boolean;
    }).shouldShowTerminalPaneActions;

    expect(shouldShow?.(false, false, true, 2)).toBe(true);
    expect(shouldShow?.(false, false, true, 1)).toBe(false);
    expect(shouldShow?.(false, false, false, 2)).toBe(false);
    expect(shouldShow?.(true, false, false, 2)).toBe(true);
    expect(shouldShow?.(true, true, true, 2)).toBe(false);
  });
});
