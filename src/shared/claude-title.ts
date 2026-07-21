/** Idle marker, then the two alternating busy markers. */
const TITLE_GLYPHS = ['✳', '⠂', '⠐'];

/** Claude's own placeholders — present, but they identify nothing. */
const GENERIC_TITLES = new Set(['claude code']);

/** The agent-fanout placeholder, e.g. '3 awaiting input · claude agents'. */
const GENERIC_AGENTS_RE = /awaiting input · claude agents$/i;

/**
 * Extracts the model-generated session title from an OSC 0 title.
 * Returns null when the title did not come from Claude Code (no glyph prefix)
 * or when it is a generic placeholder like 'Claude Code'.
 */
export function parseClaudeTitle(title: string): string | null {
  if (!title || !TITLE_GLYPHS.includes(title[0])) return null;

  const rest = title.slice(1).trim();
  if (!rest) return null;

  const lower = rest.toLowerCase();
  if (GENERIC_TITLES.has(lower) || GENERIC_AGENTS_RE.test(lower)) return null;

  return rest;
}

const USAGE_RE = /(?:^|\s)(\d+(?:\.\d+)?)([km])\/(\d+(?:\.\d+)?)([km])(?:\s|$)/i;

function toTokens(value: string, unit: string): number {
  const n = parseFloat(value);
  return unit.toLowerCase() === 'm' ? n * 1_000_000 : n * 1_000;
}

/**
 * Reads the `<used>/<total>` pair the user's statusline emits (`18k/200k`) and
 * returns it as a whole percentage. Returns null when the text has no such pair.
 */
export function parseContextUsage(text: string): number | null {
  const match = text.match(USAGE_RE);
  if (!match) return null;

  const used = toTokens(match[1], match[2]);
  const total = toTokens(match[3], match[4]);
  if (!total || used > total) return null;

  return Math.round((used / total) * 100);
}
