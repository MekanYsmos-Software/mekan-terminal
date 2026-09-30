import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./terminal-monitor', () => ({ destroyTerminal: vi.fn() }));

import type { ClaudeSession, ClaudeStatus, TerminalInstance } from '@shared/types';
import { useTerminalsStore } from './terminals';

const CWD = 'C:\\Projetos\\learn-programming';

function terminal(overrides: Partial<TerminalInstance> = {}): TerminalInstance {
  return {
    id: 'term-1',
    projectId: 'proj-1',
    status: 'running',
    exitCode: null,
    cwd: CWD,
    shell: 'claude',
    isServer: false,
    name: 'claude',
    nameSource: 'auto',
    createdAt: 1000,
    busy: false,
    waiting: false,
    ...overrides,
  };
}

function session(status: ClaudeStatus): ClaudeSession {
  return {
    sessionId: 'session-1',
    pid: 1,
    cwd: CWD,
    status,
    kind: 'interactive',
    startedAt: 2000,
    aiTitle: null,
  };
}

/** A status only lands once it has held for the store's debounce window. */
function applyHeld(status: ClaudeStatus) {
  const { applyClaudeSessions } = useTerminalsStore.getState();
  applyClaudeSessions([session(status)]);
  vi.advanceTimersByTime(10_000);
  applyClaudeSessions([session(status)]);
}

function current() {
  return useTerminalsStore.getState().terminals['proj-1'][0];
}

beforeEach(() => {
  vi.useFakeTimers();
  useTerminalsStore.setState({ terminals: { 'proj-1': [terminal()] } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('applyClaudeSessions status mapping', () => {
  it('marks a busy session as busy', () => {
    applyHeld('busy');
    expect(current()).toMatchObject({ claudeStatus: 'busy', busy: true, waiting: false });
  });

  // Claude Code reports `shell` once its turn is over but a background shell
  // (e.g. a dev server) is still running. The prompt is idle, not working.
  it('does not mark a session with only a background shell as busy', () => {
    applyHeld('busy');
    applyHeld('shell');
    expect(current()).toMatchObject({ claudeStatus: 'shell', busy: false, waiting: false });
  });
});
