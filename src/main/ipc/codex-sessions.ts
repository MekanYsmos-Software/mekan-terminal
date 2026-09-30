import { startScanning, stopScanning } from '../codex-sessions';
import * as windowManager from '../window-manager';
import type { CodexSession } from '@shared/types';

export function register() {
  startScanning((sessions: CodexSession[]) => {
    for (const win of windowManager.allWindows()) {
      win.webContents.send('codex-sessions:update', sessions);
    }
  });
}

export function dispose() {
  stopScanning();
}
