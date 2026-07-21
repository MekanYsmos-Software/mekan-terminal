import type { ClaudeSession } from './types';
import { canonicalPath } from './path-normalize';

export interface CorrelationTarget {
  id: string;
  cwd: string;
  createdAt: number;
  /** Last title parsed from the terminal's OSC 0 stream, if any. */
  claudeTitle?: string;
}

/**
 * Maps terminal id -> session. Deliberately conservative: an ambiguous terminal
 * gets no session at all rather than a guess, because a wrong correlation would
 * show another conversation's status on the tab.
 */
export function correlateSessions(
  sessions: ClaudeSession[],
  terminals: CorrelationTarget[],
): Record<string, ClaudeSession> {
  const live = sessions.filter((s) => s.kind === 'interactive');
  const result: Record<string, ClaudeSession> = {};
  const taken = new Set<string>();

  const candidatesFor = (terminal: CorrelationTarget) =>
    live.filter(
      (s) =>
        !taken.has(s.sessionId) &&
        s.startedAt >= terminal.createdAt &&
        canonicalPath(s.cwd) === canonicalPath(terminal.cwd),
    );

  // Unambiguous terminals first, so they never lose their session to a
  // tie-break decision made for a neighbour.
  const deferred: CorrelationTarget[] = [];
  for (const terminal of terminals) {
    const candidates = candidatesFor(terminal);
    if (candidates.length === 1) {
      result[terminal.id] = candidates[0];
      taken.add(candidates[0].sessionId);
    } else if (candidates.length > 1) {
      deferred.push(terminal);
    }
  }

  for (const terminal of deferred) {
    const candidates = candidatesFor(terminal);
    if (candidates.length === 1) {
      result[terminal.id] = candidates[0];
      taken.add(candidates[0].sessionId);
      continue;
    }
    if (!terminal.claudeTitle) continue;

    const byTitle = candidates.filter((s) => s.aiTitle === terminal.claudeTitle);
    if (byTitle.length === 1) {
      result[terminal.id] = byTitle[0];
      taken.add(byTitle[0].sessionId);
    }
  }

  return result;
}
