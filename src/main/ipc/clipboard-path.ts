import type { ShellType } from '@shared/types';
import { winToWslPath } from '@shared/path-normalize';

export function toShellPath(winPath: string, shellType: ShellType): string {
  const result = shellType === 'wsl' ? winToWslPath(winPath) : winPath;

  if (shellType === 'cmd') {
    return `"${result}"`;
  }

  if (shellType === 'wsl') {
    return `'${result.replace(/'/g, "'\\''")}'`;
  }

  // pwsh
  return `'${result.replace(/'/g, "''")}'`;
}
