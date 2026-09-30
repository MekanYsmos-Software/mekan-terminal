import { afterEach, describe, expect, it, vi } from 'vitest';
import { SynchronizedOutput } from './synchronized-output';

describe('SynchronizedOutput', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits a DEC 2026 frame in one write when its markers span chunks', () => {
    const write = vi.fn();
    const output = new SynchronizedOutput(write);

    output.push('before\x1b[?20');
    output.push('26hfirst');
    output.push(' second\x1b[?202');
    output.push('6lafter');

    expect(write.mock.calls.map(([data]) => data)).toEqual([
      'before',
      'first second',
      'after',
    ]);
  });

  it('flushes an unterminated frame after the safety timeout', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const output = new SynchronizedOutput(write, 100);

    output.push('\x1b[?2026hpartial frame');
    expect(write).not.toHaveBeenCalled();

    vi.advanceTimersByTime(100);

    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('partial frame');
  });

  it('keeps the cursor hidden until the corrective cursor update arrives', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const output = new SynchronizedOutput(write, 1000, 50);

    output.push(
      '\x1b[?2026h\x1b[?25lrender\x1b[13;1H\x1b[?25h\x1b[0 q\x1b[?2026l',
    );

    expect(write.mock.calls.map(([data]) => data)).toEqual([
      '\x1b[?25lrender\x1b[13;1H\x1b[0 q',
    ]);

    output.push('\x1b[?25l \x1b[15;4H\x1b[?25h');
    vi.advanceTimersByTime(50);

    expect(write.mock.calls.map(([data]) => data)).toEqual([
      '\x1b[?25lrender\x1b[13;1H\x1b[0 q',
      '\x1b[?25l \x1b[15;4H\x1b[?25h',
    ]);
  });

  it('restores the cursor when no corrective cursor update arrives', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const output = new SynchronizedOutput(write, 1000, 50);

    output.push(
      '\x1b[?2026h\x1b[?25lrender\x1b[13;1H\x1b[?25h\x1b[?2026l',
    );
    vi.advanceTimersByTime(50);

    expect(write.mock.calls.map(([data]) => data)).toEqual([
      '\x1b[?25lrender\x1b[13;1H',
      '\x1b[?25h',
    ]);
  });
});
