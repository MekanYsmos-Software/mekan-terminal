import { describe, it, expect } from 'vitest';
import { parseClaudeTitle, parseContextUsage } from './claude-title';

describe('parseClaudeTitle', () => {
  it('accepts the idle glyph', () => {
    expect(parseClaudeTitle('✳ Fix auth token refresh')).toBe('Fix auth token refresh');
  });

  it('accepts both busy glyphs', () => {
    expect(parseClaudeTitle('⠂ Fix auth token refresh')).toBe('Fix auth token refresh');
    expect(parseClaudeTitle('⠐ Fix auth token refresh')).toBe('Fix auth token refresh');
  });

  it('rejects a shell-set title', () => {
    expect(parseClaudeTitle('~/projetos/foo')).toBeNull();
    expect(parseClaudeTitle('C:\\Projetos\\mekan-terminal')).toBeNull();
    expect(parseClaudeTitle('claude · resume')).toBeNull();
  });

  it('rejects the generic placeholders', () => {
    expect(parseClaudeTitle('✳ Claude Code')).toBeNull();
    expect(parseClaudeTitle('✳ 3 awaiting input · claude agents')).toBeNull();
  });

  it('rejects an empty or glyph-only title', () => {
    expect(parseClaudeTitle('')).toBeNull();
    expect(parseClaudeTitle('✳')).toBeNull();
    expect(parseClaudeTitle('✳ ')).toBeNull();
  });
});

describe('parseContextUsage', () => {
  it('reads the statusline k/k format', () => {
    expect(parseContextUsage('Opus | mekan-terminal@main | 18k/200k | 5h 12%')).toBe(9);
  });

  it('reads the m/k format', () => {
    expect(parseContextUsage('Opus | 1.2m/2m | 5h 12%')).toBe(60);
  });

  it('reads bare pair at string start/end', () => {
    expect(parseContextUsage('18k/200k')).toBe(9);
  });

  it('rejects false positives in version strings and paths', () => {
    expect(parseContextUsage('build v1.2k/3.4k done')).toBeNull();
    expect(parseContextUsage('C:/2k/3k/file')).toBeNull();
  });

  it('returns null on unrelated text', () => {
    expect(parseContextUsage('npm run build finished in 4s')).toBeNull();
  });

  it('returns null when used exceeds total', () => {
    expect(parseContextUsage('900k/200k')).toBeNull();
  });
});
