import { BrowserWindow, clipboard, ipcMain } from 'electron';
import type {
  CodexGuiAction,
  CodexGuiImageAttachment,
  CodexGuiResponse,
  CodexGuiSettingsPatch,
} from '@shared/codex-gui';
import * as manager from '../codex-gui-manager';
import { saveCodexGuiClipboardImage } from '../codex-gui-image';

function senderWindow(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) throw new Error('No window');
  return win;
}

export function register() {
  ipcMain.handle('codex-gui:spawn', (event, projectId: string, cwd: string) =>
    manager.spawnCodexGui(projectId, cwd, senderWindow(event)));
  ipcMain.handle(
    'codex-gui:send',
    (_event, paneId: string, text: string, clientMessageId: string, images: CodexGuiImageAttachment[]) =>
      manager.sendMessage(paneId, text, clientMessageId, images),
  );
  ipcMain.handle('codex-gui:paste-image', (event, paneId: string) => {
    const win = senderWindow(event);
    return saveCodexGuiClipboardImage(manager.getPaneCwd(paneId, win), clipboard.readImage());
  });
  ipcMain.handle(
    'codex-gui:update-settings',
    (_event, paneId: string, patch: CodexGuiSettingsPatch) => manager.updateSettings(paneId, patch),
  );
  ipcMain.handle(
    'codex-gui:run-action',
    (_event, paneId: string, action: CodexGuiAction) => manager.runAction(paneId, action),
  );
  ipcMain.handle('codex-gui:status', (_event, paneId: string) => manager.getStatus(paneId));
  ipcMain.handle('codex-gui:interrupt', (_event, paneId: string) => manager.interrupt(paneId));
  ipcMain.handle(
    'codex-gui:respond',
    (_event, paneId: string, response: CodexGuiResponse) => manager.respond(paneId, response),
  );
  ipcMain.handle('codex-gui:restart', (_event, paneId: string) => manager.restart(paneId));
  ipcMain.handle('codex-gui:attach', (event, paneId: string) =>
    manager.attachWindow(paneId, senderWindow(event)));
  ipcMain.on('codex-gui:kill', (_event, paneId: string) => manager.kill(paneId));
}
