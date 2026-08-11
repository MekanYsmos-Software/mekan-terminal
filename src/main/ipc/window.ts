import { ipcMain, BrowserWindow } from 'electron';
import * as windowManager from '../window-manager';
import type { AdoptPayload, TerminalSnapshot, WindowOwnership } from '@shared/types';

function senderWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

export function register() {
  ipcMain.handle('window:open-project', (event, projectId: string, terminals: TerminalSnapshot[]) => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    const registry = windowManager.getRegistry();
    // Refuse to hand out a project this window does not own; the caller
    // re-syncs from the next ownership broadcast.
    if (registry.ownerOf(projectId) !== win.id) return false;
    windowManager.recordSnapshot(projectId, terminals);
    windowManager.createProjectWindow(projectId, win.id, terminals);
    return true;
  });

  ipcMain.handle(
    'window:transfer-project',
    (event, projectId: string, targetWindowId: number, terminals: TerminalSnapshot[]) => {
      const win = senderWindow(event);
      if (!win) throw new Error('No window');
      const registry = windowManager.getRegistry();
      if (registry.ownerOf(projectId) !== win.id) return false;
      return windowManager.transferProject(projectId, targetWindowId, terminals);
    },
  );

  ipcMain.handle('window:claim-project', (event, projectId: string) => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    return windowManager.claimProject(projectId, win.id);
  });

  ipcMain.handle('window:request-adopt', (event): AdoptPayload | null => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    const payload = windowManager.takePendingAdoption(win.id);
    if (!payload) return null;
    windowManager.attachProjectTerminals(payload.projectId, win);
    return payload;
  });

  ipcMain.on('window:report-snapshot', (event, projectId: string, terminals: TerminalSnapshot[]) => {
    const win = senderWindow(event);
    if (!win) return;
    const registry = windowManager.getRegistry();
    // Only the owner may describe a project's terminals; otherwise a stale
    // window could overwrite the snapshot handed to the next adopter.
    if (registry.ownerOf(projectId) !== win.id) return;
    windowManager.recordSnapshot(projectId, terminals);
  });

  ipcMain.handle('window:ownership', (event): WindowOwnership => {
    const win = senderWindow(event);
    if (!win) throw new Error('No window');
    const registry = windowManager.getRegistry();
    return {
      selfWindowId: win.id,
      mainWindowId: registry.mainWindowId(),
      owners: registry.owners(),
    };
  });
}
