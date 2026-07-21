import { BrowserWindow } from 'electron';
import { startScanning, stopScanning } from '../claude-sessions';
import type { ClaudeSession } from '@shared/types';

export function register(win: BrowserWindow) {
  startScanning((sessions: ClaudeSession[]) => {
    if (win.isDestroyed()) return;
    win.webContents.send('claude-sessions:update', sessions);
  });
}

export function dispose() {
  stopScanning();
}
