const WIN_DRIVE_RE = /^([A-Za-z]):[\\/](.*)$/;
const WSL_MNT_RE = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/;

/** `C:\Projetos\x` -> `/mnt/c/Projetos/x`. Non-Windows paths pass through. */
export function winToWslPath(p: string): string {
  const match = p.match(WIN_DRIVE_RE);
  if (!match) return p;
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

/** `/mnt/c/Projetos/x` -> `C:\Projetos\x`. Native Linux paths pass through. */
export function wslToWinPath(p: string): string {
  const match = p.match(WSL_MNT_RE);
  if (!match) return p;
  return `${match[1].toUpperCase()}:\\${(match[2] || '').replace(/\//g, '\\')}`;
}

/**
 * Comparable form for paths that may arrive in either flavour. Session files
 * written from WSL use `/mnt/c/...` while Windows ones use `C:\...`.
 */
export function canonicalPath(p: string): string {
  return wslToWinPath(p)
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}
