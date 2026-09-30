import { describe, it, expect } from 'vitest';
import { parseCodexTitle } from './codex-title';

describe('parseCodexTitle', () => {
  it('rejects default Codex titles', () => {
    expect(parseCodexTitle('OpenAI Codex')).toBeNull();
    expect(parseCodexTitle('OpenAI Codex(v0.143.0)')).toBeNull();
    expect(parseCodexTitle('>_ OpenAI Codex')).toBeNull();
  });

  it('strips Codex prefixes from user-facing titles', () => {
    expect(parseCodexTitle('Codex: Fix terminal status')).toBe('Fix terminal status');
    expect(parseCodexTitle('OpenAI Codex - Fix terminal status')).toBe('Fix terminal status');
  });

  it('keeps a plain task title', () => {
    expect(parseCodexTitle('Fix terminal status')).toBe('Fix terminal status');
  });
});
