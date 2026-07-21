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

  const candidatesFor = (terminal: CorrelationTarget) =>
    live.filter(
      (s) =>
        s.startedAt >= terminal.createdAt &&
        canonicalPath(s.cwd) === canonicalPath(terminal.cwd),
    );

  // Resolve each terminal to the single session it would claim on its own,
  // using the same rules as before: unambiguous when it has exactly one
  // candidate, otherwise the ai-title tie-break among ITS OWN candidates.
  // This is computed independently per terminal (no shared "taken" state),
  // so the result never depends on array order.
  const desired = new Map<string, ClaudeSession>();
  for (const terminal of terminals) {
    const candidates = candidatesFor(terminal);
    if (candidates.length === 1) {
      desired.set(terminal.id, candidates[0]);
    } else if (candidates.length > 1 && terminal.claudeTitle) {
      const byTitle = candidates.filter((s) => s.aiTitle === terminal.claudeTitle);
      if (byTitle.length === 1) desired.set(terminal.id, byTitle[0]);
    }
  }

  // Group terminals by the session they each resolved to, so a session
  // wanted by more than one terminal (contested) can be settled by title
  // evidence instead of by whichever terminal happens to come first.
  const contendersBySession = new Map<string, CorrelationTarget[]>();
  for (const terminal of terminals) {
    const session = desired.get(terminal.id);
    if (!session) continue;
    const contenders = contendersBySession.get(session.sessionId) ?? [];
    contenders.push(terminal);
    contendersBySession.set(session.sessionId, contenders);
  }

  for (const contenders of contendersBySession.values()) {
    let winner: CorrelationTarget | undefined;
    if (contenders.length === 1) {
      winner = contenders[0];
    } else {
      // Contested: only a lone terminal with a claude title (proof it is
      // actually running Claude) can claim the session. If none or several
      // have one, the session is too ambiguous to assign to anyone.
      const withTitle = contenders.filter((t) => t.claudeTitle);
      if (withTitle.length === 1) winner = withTitle[0];
    }
    if (winner) {
      result[winner.id] = desired.get(winner.id)!;
    }
  }

  return result;
}
