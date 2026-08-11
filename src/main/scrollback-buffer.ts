/**
 * Default cap on retained terminal output per PTY. Enough to refill a screen
 * plus a useful amount of history when a terminal is adopted by another
 * window, without letting a chatty process grow main-process memory forever.
 */
export const SCROLLBACK_LIMIT_BYTES = 256 * 1024;

export interface ScrollbackBuffer {
  append(data: string): void;
  read(): string;
  size(): number;
  clear(): void;
}

/**
 * Retains the tail of a terminal's output so a window that adopts the terminal
 * later can be replayed into. Chunks are dropped whole from the front; a single
 * chunk bigger than the limit is truncated to its tail, because the end of the
 * output is what matters on screen.
 */
export function createScrollbackBuffer(limitBytes: number): ScrollbackBuffer {
  let chunks: string[] = [];
  let bytes = 0;

  function trim() {
    while (bytes > limitBytes && chunks.length > 1) {
      bytes -= Buffer.byteLength(chunks[0], 'utf8');
      chunks.shift();
    }
    if (bytes > limitBytes && chunks.length === 1) {
      const only = Buffer.from(chunks[0], 'utf8');
      const tail = only.subarray(only.length - limitBytes).toString('utf8');
      chunks = [tail];
      bytes = Buffer.byteLength(tail, 'utf8');
    }
  }

  return {
    append(data) {
      if (!data) return;
      chunks.push(data);
      bytes += Buffer.byteLength(data, 'utf8');
      trim();
    },
    read() {
      return chunks.join('');
    },
    size() {
      return bytes;
    },
    clear() {
      chunks = [];
      bytes = 0;
    },
  };
}
