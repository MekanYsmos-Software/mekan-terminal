import { describe, it, expect } from 'vitest';
import { correlateSessions } from './claude-correlate';
import type { ClaudeSession } from './types';

function session(over: Partial<ClaudeSession> = {}): ClaudeSession {
  return {
    sessionId: 's1',
    pid: 1,
    cwd: 'C:\\Projetos\\mekan-terminal',
    status: 'busy',
    kind: 'interactive',
    startedAt: 2000,
    aiTitle: null,
    ...over,
  };
}

const terminal = { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 };

describe('correlateSessions', () => {
  it('matches a single session in the same cwd', () => {
    const result = correlateSessions([session()], [terminal]);
    expect(result.t1.sessionId).toBe('s1');
  });

  it('matches across the WSL and Windows path flavours', () => {
    const result = correlateSessions(
      [session({ cwd: '/mnt/c/Projetos/mekan-terminal' })],
      [terminal],
    );
    expect(result.t1.sessionId).toBe('s1');
  });

  it('ignores non-interactive sessions', () => {
    const result = correlateSessions([session({ kind: 'sdk' })], [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('rejects an orphan that started before the terminal existed', () => {
    const result = correlateSessions([session({ startedAt: 500 })], [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('ignores a session in a different cwd', () => {
    const result = correlateSessions([session({ cwd: 'C:\\Projetos\\other' })], [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('breaks a tie using the ai title', () => {
    const sessions = [
      session({ sessionId: 's1', aiTitle: 'Fix auth bug' }),
      session({ sessionId: 's2', aiTitle: 'Add dark mode' }),
    ];
    const terminals = [{ ...terminal, claudeTitle: 'Add dark mode' }];
    const result = correlateSessions(sessions, terminals);
    expect(result.t1.sessionId).toBe('s2');
  });

  it('correlates nothing when a tie cannot be broken', () => {
    const sessions = [session({ sessionId: 's1' }), session({ sessionId: 's2' })];
    const result = correlateSessions(sessions, [terminal]);
    expect(result.t1).toBeUndefined();
  });

  it('correlates nothing when the transcript title is unavailable', () => {
    const sessions = [
      session({ sessionId: 's1', aiTitle: null }),
      session({ sessionId: 's2', aiTitle: null }),
    ];
    const terminals = [{ ...terminal, claudeTitle: 'Add dark mode' }];
    const result = correlateSessions(sessions, terminals);
    expect(result.t1).toBeUndefined();
  });

  it('does not give the same session to two terminals', () => {
    // NOTE: under the old array-position-wins rule this asserted
    // matched.length === 1 (whichever terminal came first in the array).
    // Under the new evidence-based rule, two terminals contesting the same
    // session with no claudeTitle evidence on either side correlate to
    // NEITHER terminal (see "correlates nothing when two terminals contest
    // one session and neither has a claude title" below), so the correct,
    // stronger assertion here is 0. The invariant this test guards for —
    // a session is never assigned to two terminals — still holds.
    const terminals = [
      { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
      { id: 't2', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
    ];
    const result = correlateSessions([session()], terminals);
    const matched = [result.t1, result.t2].filter(Boolean);
    expect(matched).toHaveLength(0);
  });

  it('correlates nothing when two terminals contest one session and neither has a claude title', () => {
    const terminals = [
      { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
      { id: 't2', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
    ];
    const result = correlateSessions([session()], terminals);
    expect(result.t1).toBeUndefined();
    expect(result.t2).toBeUndefined();
  });

  it('gives a contested session to the one terminal with a claude title', () => {
    const terminals = [
      { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
      { id: 't2', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000, claudeTitle: 'Fix auth bug' },
    ];
    const result = correlateSessions([session()], terminals);
    expect(result.t1).toBeUndefined();
    expect(result.t2.sessionId).toBe('s1');
  });

  it('picks the terminal with a claude title regardless of array order', () => {
    const terminals = [
      { id: 't2', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000, claudeTitle: 'Fix auth bug' },
      { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000 },
    ];
    const result = correlateSessions([session()], terminals);
    expect(result.t1).toBeUndefined();
    expect(result.t2.sessionId).toBe('s1');
  });

  it('correlates nothing when both contesting terminals have a claude title', () => {
    const terminals = [
      { id: 't1', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000, claudeTitle: 'Fix auth bug' },
      { id: 't2', cwd: 'C:\\Projetos\\mekan-terminal', createdAt: 1000, claudeTitle: 'Add dark mode' },
    ];
    const result = correlateSessions([session()], terminals);
    expect(result.t1).toBeUndefined();
    expect(result.t2).toBeUndefined();
  });
});
