import { describe, it, expect } from 'vitest';
import { winToWslPath, wslToWinPath, canonicalPath } from './path-normalize';

describe('winToWslPath', () => {
  it('converts a drive path and lowercases the letter', () => {
    expect(winToWslPath('C:\\Projetos\\mekan')).toBe('/mnt/c/Projetos/mekan');
  });

  it('preserves spaces', () => {
    expect(winToWslPath('C:\\My Projects\\a')).toBe('/mnt/c/My Projects/a');
  });

  it('leaves a non-Windows path untouched', () => {
    expect(winToWslPath('/home/lucas')).toBe('/home/lucas');
  });
});

describe('wslToWinPath', () => {
  it('converts a /mnt path and uppercases the drive', () => {
    expect(wslToWinPath('/mnt/c/Projetos/mekan')).toBe('C:\\Projetos\\mekan');
  });

  it('leaves a native Linux path untouched', () => {
    expect(wslToWinPath('/home/lucas/code')).toBe('/home/lucas/code');
  });

  it('round trips with winToWslPath', () => {
    expect(wslToWinPath(winToWslPath('D:\\a\\b'))).toBe('D:\\a\\b');
  });

  it('converts bare drive root', () => {
    expect(wslToWinPath('/mnt/c')).toBe('C:\\');
  });
});

describe('canonicalPath', () => {
  it('makes the two roots compare equal', () => {
    expect(canonicalPath('/mnt/c/Projetos/mekan-terminal'))
      .toBe(canonicalPath('C:\\Projetos\\mekan-terminal'));
  });

  it('ignores a trailing separator', () => {
    expect(canonicalPath('C:\\Projetos\\x\\')).toBe(canonicalPath('C:\\Projetos\\x'));
  });

  it('ignores case', () => {
    expect(canonicalPath('C:\\PROJETOS\\X')).toBe(canonicalPath('c:\\projetos\\x'));
  });

  it('keeps distinct paths distinct', () => {
    expect(canonicalPath('C:\\a')).not.toBe(canonicalPath('C:\\b'));
  });

  it('equalizes drive root from WSL and Windows', () => {
    expect(canonicalPath('/mnt/c')).toBe(canonicalPath('C:\\'));
  });

  it('equalizes drive root with trailing slash from WSL and Windows', () => {
    expect(canonicalPath('/mnt/c/')).toBe(canonicalPath('C:\\'));
  });
});
