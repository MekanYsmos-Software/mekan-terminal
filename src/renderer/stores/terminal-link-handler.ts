import type { ILinkHandler } from 'xterm';

export function createTerminalLinkHandler(
  openExternal: (url: string) => void | Promise<void>,
): ILinkHandler {
  return {
    activate: (_event, uri) => {
      void openExternal(uri);
    },
  };
}
