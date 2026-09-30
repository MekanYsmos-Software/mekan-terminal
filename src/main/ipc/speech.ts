import { ipcMain, BrowserWindow, app } from 'electron';
import { spawn, ChildProcess } from 'child_process';
import * as readline from 'readline';
import * as path from 'path';
import * as fs from 'fs';
import type { SpeechEvent } from '@shared/types';

// Drives the bundled native WinRT speech-to-text helper (stt-helper.exe). Only
// one recognition session runs at a time; starting again replaces the previous.

let child: ChildProcess | null = null;
/** Sound was observed this session — distinguishes silence (AV block) from idle. */
let everSawSound = false;
let reportedNoAudio = false;

function helperPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'stt-helper.exe')
    : path.join(__dirname, '..', '..', 'bin', 'stt-helper.exe');
}

function send(win: BrowserWindow, event: SpeechEvent) {
  if (!win.isDestroyed()) win.webContents.send('speech:event', event);
}

function stop() {
  const c = child;
  if (!c) return;
  child = null;
  try { c.stdin?.write('stop\n'); } catch { /* already gone */ }
  // Give it a moment to stop the recognizer cleanly, then ensure it is dead.
  setTimeout(() => { try { c.kill(); } catch { /* already gone */ } }, 700);
}

export function register() {
  ipcMain.handle('speech:start', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;

    if (child) stop();
    everSawSound = false;
    reportedNoAudio = false;

    const exe = helperPath();
    if (!fs.existsSync(exe)) {
      send(win, { type: 'error', message: 'Speech helper not found. Rebuild the app.' });
      return false;
    }

    const proc = spawn(exe, ['pt-BR'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child = proc;

    const rl = readline.createInterface({ input: proc.stdout! });
    rl.on('line', (line) => {
      const tab = line.indexOf('\t');
      const kind = tab === -1 ? line : line.slice(0, tab);
      const payload = tab === -1 ? '' : line.slice(tab + 1);
      switch (kind) {
        case 'R':
          send(win, { type: 'result', text: payload });
          break;
        case 'H':
          send(win, { type: 'hypothesis', text: payload });
          break;
        case 'S':
          if (payload === 'SoundStarted' || payload === 'SpeechDetected') everSawSound = true;
          break;
        case 'C':
          // A completion with no sound ever = the mic stream is silent, which
          // on this app almost always means antivirus mic protection.
          if (!everSawSound && !reportedNoAudio && payload.includes('Timeout')) {
            reportedNoAudio = true;
            send(win, { type: 'no-audio' });
          }
          break;
        case 'E':
          send(win, { type: 'error', message: payload });
          break;
      }
    });

    proc.on('spawn', () => send(win, { type: 'listening' }));
    proc.on('error', (err) => {
      if (child === proc) child = null;
      send(win, { type: 'error', message: err.message });
    });
    proc.on('exit', () => {
      rl.close();
      if (child === proc) child = null;
      send(win, { type: 'stopped' });
    });

    return true;
  });

  ipcMain.on('speech:stop', () => stop());
}

export function killActive() {
  stop();
}
