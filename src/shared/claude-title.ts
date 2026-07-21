/** Idle marker, then the two alternating busy markers. */
const TITLE_GLYPHS = ['✳', '⠂', '⠐'];

/** Claude's own placeholders — present, but they identify nothing. */
const GENERIC_TITLES = new Set(['claude code', 'claude · resume']);

/**
 * Extracts the model-generated session title from an OSC 0 title.
 * Returns null when the title did not come from Claude Code, which is how a
 * shell prompt writing to the title is filtered out.
 */
export function parseClaudeTitle(title: string): string | null {
  if (!title || !TITLE_GLYPHS.includes(title[0])) return null;

  const rest = title.slice(1).trim();
  if (!rest) return null;

  const lower = rest.toLowerCase();
  if (GENERIC_TITLES.has(lower)) return null;
  if (lower.endsWith('claude agents')) return null;

  return rest;
}

const USAGE_RE = /(\d+(?:\.\d+)?)([km])\/(\d+(?:\.\d+)?)([km])/i;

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
