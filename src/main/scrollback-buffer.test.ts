import { describe, it, expect } from 'vitest';
import { createScrollbackBuffer } from './scrollback-buffer';

describe('createScrollbackBuffer', () => {
  it('starts empty', () => {
    const buf = createScrollbackBuffer(100);
    expect(buf.read()).toBe('');
    expect(buf.size()).toBe(0);
  });

  it('returns appended chunks in order', () => {
    const buf = createScrollbackBuffer(100);
    buf.append('a');
    buf.append('b');
    buf.append('c');
    expect(buf.read()).toBe('abc');
  });

  it('drops the oldest chunks once the limit is exceeded', () => {
    const buf = createScrollbackBuffer(5);
    buf.append('111');
    buf.append('222');
    buf.append('333');
    // '111' is dropped whole; '222333' is 6 bytes which still exceeds 5, so
    // '222' goes too.
    expect(buf.read()).toBe('333');
    expect(buf.size()).toBe(3);
  });

  it('keeps the tail of a single chunk larger than the limit', () => {
    const buf = createScrollbackBuffer(4);
    buf.append('abcdefgh');
    expect(buf.read()).toBe('efgh');
    expect(buf.size()).toBe(4);
  });

  it('measures size in bytes, not code units', () => {
    const buf = createScrollbackBuffer(100);
    buf.append('é');
    expect(buf.size()).toBe(2);
  });

  it('clears back to empty', () => {
    const buf = createScrollbackBuffer(100);
    buf.append('data');
    buf.clear();
    expect(buf.read()).toBe('');
    expect(buf.size()).toBe(0);
  });
});
