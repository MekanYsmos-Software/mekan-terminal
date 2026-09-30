import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CodexGuiImageAttachment } from '@shared/codex-gui';

interface ClipboardImage {
  isEmpty(): boolean;
  toPNG(): Buffer;
  toDataURL(): string;
}

function ensureTemporaryImagesAreIgnored(cwd: string): void {
  const ignorePath = path.join(cwd, '.gitignore');
  const existing = fs.existsSync(ignorePath) ? fs.readFileSync(ignorePath, 'utf8') : '';
  if (existing.split(/\r?\n/).some((line) => line.trim() === '.mekan/')) return;
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(ignorePath, `${separator}.mekan/\n`, 'utf8');
}

export function saveCodexGuiClipboardImage(
  cwd: string,
  image: ClipboardImage,
): CodexGuiImageAttachment | null {
  if (image.isEmpty()) return null;
  const directory = path.join(cwd, '.mekan', 'tmp');
  fs.mkdirSync(directory, { recursive: true });
  ensureTemporaryImagesAreIgnored(cwd);
  const name = `paste-${Date.now()}-${randomUUID()}.png`;
  const imagePath = path.join(directory, name);
  fs.writeFileSync(imagePath, image.toPNG());
  return { path: imagePath, name, previewUrl: image.toDataURL() };
}
