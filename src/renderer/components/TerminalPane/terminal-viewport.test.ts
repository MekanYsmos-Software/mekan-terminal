import { describe, expect, it } from 'vitest';
import { syncTerminalViewport } from './terminal-viewport';

describe('syncTerminalViewport', () => {
  it('synchronizes the DOM scroll position immediately after a cached terminal is reattached', () => {
    const viewport = {
      scrollTop: 0,
      bufferPosition: 84,
      rowHeight: 10,
      syncScrollArea(immediate = false) {
        if (immediate) this.scrollTop = this.bufferPosition * this.rowHeight;
      },
    };
    const terminal = { _core: { viewport } };

    syncTerminalViewport(terminal);

    expect(viewport.scrollTop).toBe(840);
  });
});
