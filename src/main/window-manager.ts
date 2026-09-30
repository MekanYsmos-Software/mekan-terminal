import { app, BrowserWindow } from 'electron';
import path from 'path';
import { createWindowRegistry, type WindowRegistry } from './window-registry';
import * as ptyManager from './pty-manager';
import * as claudeManager from './claude-manager';
import * as codexGuiManager from './codex-gui-manager';
import type { AdoptPayload, TerminalSnapshot, WindowOwnership } from '@shared/types';

const registry = createWindowRegistry();
const browserWindows = new Map<number, BrowserWindow>();

/**
 * Payloads waiting for a window to ask for them. A window pulls rather than
 * being pushed, so a freshly created window can collect its project as soon as
 * its renderer is ready without the main process having to guess when that is.
 * A queue per window, because several projects can be handed to the same window
 * before it gets around to asking for any of them.
 */
const pendingAdoptions = new Map<number, AdoptPayload[]>();

function queueAdoption(windowId: number, payload: AdoptPayload) {
  const queue = pendingAdoptions.get(windowId);
  if (queue) queue.push(payload);
  else pendingAdoptions.set(windowId, [payload]);
}

/**
 * The most recent terminal snapshot each project's owner reported. A window
 * that is closing cannot be queried synchronously, so the last snapshot it
 * reported is what gets handed to the window receiving the project.
 */
const lastReportedSnapshots = new Map<string, TerminalSnapshot[]>();

export function getRegistry(): WindowRegistry {
  return registry;
}

export function allWindows(): BrowserWindow[] {
  return [...browserWindows.values()].filter((w) => !w.isDestroyed());
}

export function isMainWindow(win: BrowserWindow): boolean {
  return registry.get(win.id)?.kind === 'main';
}

export function broadcastOwnership() {
  const owners = registry.owners();
  const mainWindowId = registry.mainWindowId();
  for (const win of allWindows()) {
    const payload: WindowOwnership = { selfWindowId: win.id, mainWindowId, owners };
    win.webContents.send('window:ownership-changed', payload);
  }
}

function loadRenderer(win: BrowserWindow, query: Record<string, string>) {
  const search = new URLSearchParams(query).toString();
  if (process.env.NODE_ENV === 'development') {
    win.loadURL(`http://localhost:5173${search ? `?${search}` : ''}`);
  } else {
    const indexPath = path.join(__dirname, '../renderer/index.html');
    if (search) win.loadFile(indexPath, { query });
    else win.loadFile(indexPath);
  }
}

function baseOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    title: 'Mekan Terminal',
    backgroundColor: '#0e0e10',
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  };
}

function wireCommonEvents(win: BrowserWindow) {
  win.on('maximize', () => win.webContents.send('window:maximized-change', true));
  win.on('unmaximize', () => win.webContents.send('window:maximized-change', false));
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('[window] did-fail-load', { windowId: win.id, errorCode, errorDescription, validatedURL });
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[window] render-process-gone', { windowId: win.id, details });
  });
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    console.log('[renderer]', { windowId: win.id, level, message, line, sourceId });
  });
}

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow(baseOptions());
  registry.add({ id: win.id, kind: 'main' });
  browserWindows.set(win.id, win);
  wireCommonEvents(win);
  win.on('closed', () => {
    registry.remove(win.id);
    browserWindows.delete(win.id);
    pendingAdoptions.delete(win.id);
    // The main window's lifetime is the app's lifetime: it hosts the sidebar,
    // so without it there is no way back to any project window.
    app.quit();
  });
  loadRenderer(win, {});
  return win;
}

export function createProjectWindow(
  projectId: string,
  originWindowId: number,
  terminals: TerminalSnapshot[],
): BrowserWindow {
  const win = new BrowserWindow(baseOptions());
  registry.add({ id: win.id, kind: 'project', projectId, originWindowId });
  browserWindows.set(win.id, win);
  registry.setOwner(projectId, win.id);
  queueAdoption(win.id, { projectId, terminals });
  wireCommonEvents(win);

  // Closing a dedicated window hands its project back rather than ending its
  // terminals. The processes live in the main process, so returning them is
  // just re-pointing them at the target window once it asks.
  win.on('close', () => {
    const target = registry.returnTargetFor(win.id);
    const record = registry.get(win.id);
    if (target !== null && record?.projectId) {
      const targetWin = browserWindows.get(target);
      if (targetWin && !targetWin.isDestroyed()) {
        transferProject(record.projectId, target, lastReportedSnapshots.get(record.projectId) ?? []);
      }
    }
  });

  win.on('closed', () => {
    registry.remove(win.id);
    browserWindows.delete(win.id);
    pendingAdoptions.delete(win.id);
    broadcastOwnership();
  });

  loadRenderer(win, { window: 'project', projectId });
  broadcastOwnership();
  return win;
}

export function recordSnapshot(projectId: string, terminals: TerminalSnapshot[]) {
  lastReportedSnapshots.set(projectId, terminals);
}

export function transferProject(
  projectId: string,
  targetWindowId: number,
  terminals: TerminalSnapshot[],
): boolean {
  const targetWin = browserWindows.get(targetWindowId);
  if (!targetWin || targetWin.isDestroyed()) return false;
  registry.setOwner(projectId, targetWindowId);
  recordSnapshot(projectId, terminals);
  queueAdoption(targetWindowId, { projectId, terminals });
  targetWin.webContents.send('window:adopt-available', projectId);
  broadcastOwnership();
  return true;
}

/**
 * Pull a project away from whichever window currently owns it. Used by the
 * "Bring to This Window" action, which by definition runs in a window that is
 * not the owner, so the owner-authorized transfer path does not apply.
 */
export function claimProject(projectId: string, targetWindowId: number): boolean {
  const previousOwner = registry.ownerOf(projectId);
  const terminals = lastReportedSnapshots.get(projectId) ?? [];
  const moved = transferProject(projectId, targetWindowId, terminals);
  if (!moved) return false;
  // A dedicated window that just lost its only project has nothing left to
  // show. destroy() rather than close(): the close handler would try to hand
  // the project back to its origin and undo this claim.
  if (previousOwner !== null && previousOwner !== targetWindowId) {
    const record = registry.get(previousOwner);
    const previousWin = browserWindows.get(previousOwner);
    if (record?.kind === 'project' && previousWin && !previousWin.isDestroyed()) {
      previousWin.destroy();
    }
  }
  return true;
}

export function takePendingAdoption(windowId: number): AdoptPayload | null {
  const queue = pendingAdoptions.get(windowId);
  if (!queue || queue.length === 0) {
    pendingAdoptions.delete(windowId);
    return null;
  }
  const payload = queue.shift() ?? null;
  if (queue.length === 0) pendingAdoptions.delete(windowId);
  return payload;
}

/**
 * Re-point every live terminal of a project at `win`. Individual panes attach
 * themselves once subscribed; this is the sweep for terminals whose panes are
 * not mounted (background or server terminals), so their output is not sent to
 * a window that no longer displays them.
 */
export function attachProjectTerminals(projectId: string, win: BrowserWindow) {
  for (const id of ptyManager.listByProject(projectId)) {
    ptyManager.reassignWindow(id, win);
  }
  for (const id of claudeManager.listByProject(projectId)) {
    claudeManager.attachWindow(id, win);
  }
  for (const id of codexGuiManager.listByProject(projectId)) {
    codexGuiManager.reassignWindow(id, win);
  }
}
