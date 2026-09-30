const GENERIC_TITLE_RE = /^(?:>?_?\s*)?(?:openai\s+)?codex(?:\s*\(v?[\d.]+\))?$/i;
const TITLE_PREFIX_RE = /^(?:codex|openai codex)\s*[:|-]\s*/i;
const LEADING_MARK_RE = /^[^\p{L}\p{N}]+/u;

/**
 * Extracts a user-facing Codex thread title from an OSC 0 title.
 * The default Codex title only identifies the app, so ignore it.
 */
export function parseCodexTitle(title: string): string | null {
  const trimmed = title.trim();
  if (!trimmed) return null;

  const withoutMarks = trimmed.replace(LEADING_MARK_RE, '').trim();
  const withoutPrefix = withoutMarks.replace(TITLE_PREFIX_RE, '').trim();
  if (!withoutPrefix || GENERIC_TITLE_RE.test(withoutPrefix)) return null;

  return withoutPrefix;
}
