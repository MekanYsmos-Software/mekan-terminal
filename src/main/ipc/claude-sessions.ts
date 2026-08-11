import { startScanning, stopScanning } from '../claude-sessions';
import * as windowManager from '../window-manager';
import type { ClaudeSession } from '@shared/types';

export function register() {
  startScanning((sessions: ClaudeSession[]) => {
    // Every window scans the same session set; each one correlates only against
    // the terminals it holds, so two windows cannot claim the same session.
    for (const win of windowManager.allWindows()) {
      win.webContents.send('claude-sessions:update', sessions);
    }
  });
}

export function dispose() {
  stopScanning();
}
