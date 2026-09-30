import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveCodexGuiClipboardImage } from './codex-gui-image';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('Codex GUI clipboard images', () => {
  it('stores a PNG under the project and returns a renderer preview', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mekan-codex-image-'));
    temporaryDirectories.push(cwd);
    const bytes = Buffer.from('png bytes');

    const attachment = saveCodexGuiClipboardImage(cwd, {
      isEmpty: () => false,
      toPNG: () => bytes,
      toDataURL: () => 'data:image/png;base64,cG5nIGJ5dGVz',
    });

    expect(attachment).toMatchObject({ name: expect.stringMatching(/^paste-.*\.png$/), previewUrl: 'data:image/png;base64,cG5nIGJ5dGVz' });
    expect(attachment && fs.readFileSync(attachment.path)).toEqual(bytes);
    expect(fs.readFileSync(path.join(cwd, '.gitignore'), 'utf-8')).toContain('.mekan/');
  });

  it('returns null for an empty clipboard image', () => {
    expect(saveCodexGuiClipboardImage('C:\\Project', {
      isEmpty: () => true,
      toPNG: () => Buffer.alloc(0),
      toDataURL: () => '',
    })).toBeNull();
  });
});
