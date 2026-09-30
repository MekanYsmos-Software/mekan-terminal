import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import log from 'electron-log';
import * as configStore from './config-store';
import * as projectsIpc from './ipc/projects';
import * as terminalIpc from './ipc/terminal';
import * as gitIpc from './ipc/git';
import * as filesIpc from './ipc/files';
import * as claudeIpc from './ipc/claude';
import * as claudeUsageIpc from './ipc/claude-usage';
import * as clipboardIpc from './ipc/clipboard';
import * as claudeSessionsIpc from './ipc/claude-sessions';
import * as codexSessionsIpc from './ipc/codex-sessions';
import * as codexGuiIpc from './ipc/codex-gui';
import * as speechIpc from './ipc/speech';
import * as windowIpc from './ipc/window';
import * as windowManager from './window-manager';
import * as ptyManager from './pty-manager';
import * as claudeManager from './claude-manager';
import * as codexGuiManager from './codex-gui-manager';
import { getGpuDiagnostics } from './startup-config';

autoUpdater.logger = log;
if (log.transports.file) {
  log.transports.file.level = 'info';
}

app.once('gpu-info-update', () => {
  log.info('GPU acceleration status', getGpuDiagnostics(app));
});

process.on('uncaughtException', (err) => {
  if (err.message?.includes('Cannot resize a pty that has already exited')) return;
  console.error('Uncaught exception:', err);
});

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    log.info('Auto-updater: checking for update...');
  });

  autoUpdater.on('update-available', (info) => {
    log.info('Auto-updater: update available', info.version);
    for (const win of windowManager.allWindows()) win.webContents.send('updater:available', info.version);
  });

  autoUpdater.on('update-not-available', (info) => {
    log.info('Auto-updater: up to date', info.version);
  });

  autoUpdater.on('download-progress', (progress) => {
    log.info(`Auto-updater: downloading ${Math.round(progress.percent)}%`);
  });

  autoUpdater.on('update-downloaded', (info) => {
    log.info('Auto-updater: update downloaded', info.version);
    for (const win of windowManager.allWindows()) win.webContents.send('updater:downloaded', info.version);
  });

  autoUpdater.on('error', (err) => {
    log.error('Auto-updater error:', err);
  });

  ipcMain.on('updater:install', () => {
    autoUpdater.quitAndInstall();
  });

  autoUpdater.checkForUpdatesAndNotify();
}

app.whenReady().then(() => {
  configStore.init();
  projectsIpc.register();
  terminalIpc.register();
  gitIpc.register();
  filesIpc.register();
  claudeIpc.register();
  claudeUsageIpc.register();
  clipboardIpc.register();
  codexGuiIpc.register();
  speechIpc.register();

  ipcMain.handle('shell:open-external', (_event, url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://')) shell.openExternal(url);
  });

  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  windowIpc.register();
  windowManager.createMainWindow();
  claudeSessionsIpc.register();
  codexSessionsIpc.register();
  setupAutoUpdater();
});

app.on('before-quit', () => {
  ptyManager.killAll();
  claudeManager.killAll();
  codexGuiManager.killAll();
  speechIpc.killActive();
});

app.on('will-quit', () => {
  claudeSessionsIpc.dispose();
  codexSessionsIpc.dispose();
});

app.on('window-all-closed', () => {
  app.quit();
});
