const BEGIN_SYNCHRONIZED_OUTPUT = '\x1b[?2026h';
const END_SYNCHRONIZED_OUTPUT = '\x1b[?2026l';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

function splitPossibleMarker(data: string, marker: string): [string, string] {
  const maxLength = Math.min(data.length, marker.length - 1);
  for (let length = maxLength; length > 0; length -= 1) {
    const suffix = data.slice(-length);
    if (marker.startsWith(suffix)) {
      return [data.slice(0, -length), suffix];
    }
  }
  return [data, ''];
}

export class SynchronizedOutput {
  private pending = '';
  private frame: string | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorShowTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly write: (data: string) => void,
    private readonly timeoutMs = 1000,
    private readonly cursorShowDelayMs = 50,
  ) {}

  push(data: string): void {
    this.pending += data;

    while (this.pending) {
      const marker = this.frame === null
        ? BEGIN_SYNCHRONIZED_OUTPUT
        : END_SYNCHRONIZED_OUTPUT;
      const markerIndex = this.pending.indexOf(marker);

      if (markerIndex >= 0) {
        const ready = this.pending.slice(0, markerIndex);
        this.pending = this.pending.slice(markerIndex + marker.length);

        if (this.frame === null) {
          if (ready) this.writeReady(ready);
          this.frame = '';
          this.flushTimer = setTimeout(() => this.flush(), this.timeoutMs);
        } else {
          this.frame += ready;
          if (this.frame) this.writeCompletedFrame(this.frame);
          this.frame = null;
          if (this.flushTimer) clearTimeout(this.flushTimer);
          this.flushTimer = null;
        }
        continue;
      }

      const [ready, possibleMarker] = splitPossibleMarker(this.pending, marker);
      if (this.frame === null) {
        if (ready) this.writeReady(ready);
      } else {
        this.frame += ready;
      }
      this.pending = possibleMarker;
      return;
    }
  }

  dispose(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.cursorShowTimer) clearTimeout(this.cursorShowTimer);
    this.flushTimer = null;
    this.cursorShowTimer = null;
  }

  private flush(): void {
    if (this.frame === null) return;
    const data = this.frame + this.pending;
    this.frame = null;
    this.pending = '';
    this.flushTimer = null;
    if (data) this.writeReady(data);
  }

  private writeCompletedFrame(data: string): void {
    const cursorShowIndex = data.lastIndexOf(SHOW_CURSOR);
    const cursorHideIndex = data.lastIndexOf(HIDE_CURSOR);
    if (cursorHideIndex < 0 || cursorShowIndex < cursorHideIndex) {
      this.writeReady(data);
      return;
    }

    const stabilized = data.slice(0, cursorShowIndex)
      + data.slice(cursorShowIndex + SHOW_CURSOR.length);
    if (stabilized) this.write(stabilized);

    if (this.cursorShowTimer) clearTimeout(this.cursorShowTimer);
    this.cursorShowTimer = setTimeout(() => {
      this.cursorShowTimer = null;
      this.write(SHOW_CURSOR);
    }, this.cursorShowDelayMs);
  }

  private writeReady(data: string): void {
    if (this.cursorShowTimer && data.includes(SHOW_CURSOR)) {
      clearTimeout(this.cursorShowTimer);
      this.cursorShowTimer = null;
    }
    this.write(data);
  }
}
