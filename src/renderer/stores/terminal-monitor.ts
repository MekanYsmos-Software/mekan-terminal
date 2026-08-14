import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from 'xterm-addon-web-links';
import { SearchAddon } from 'xterm-addon-search';
import { WebglAddon } from 'xterm-addon-webgl';
import { parseClaudeTitle, parseContextUsage } from '@shared/claude-title';
import { useTerminalsStore } from './terminals';

const TYPING_SUPPRESS_MS = 1000;
const WAITING_DELAY_MS = 2000;
const DATA_WINDOW_MS = 500;
const DATA_THRESHOLD = 200;
const CURSOR_COLOR = '#6366f1';
/** DECSET 1004 focus-in / focus-out, emitted by xterm, never typed. */
const FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O']);
const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b\][^\x1b]*\x1b\\/g;

// node-pty spawns with ConPTY on Windows. Without telling xterm the backend and
// Windows build, its reflow miscalculates ConPTY's line-wrap semantics on
// resize, leaving stale columns on the right edge (Claude Code's TUI shows this
// as broken frames after a pane resizes). Passing the build lets xterm pick the
// native-reflow path on modern ConPTY instead of the legacy line-joining one.
const WINDOWS_BUILD = window.mekan.utils.windowsBuild;
const windowsPty = WINDOWS_BUILD
  ? { windowsPty: { backend: 'conpty' as const, buildNumber: WINDOWS_BUILD } }
  : {};

const XTERM_OPTIONS = {
  ...windowsPty,
  theme: {
    background: '#09090b',
    foreground: '#d4d4d8',
    cursor: CURSOR_COLOR,
    cursorAccent: '#09090b',
    selectionBackground: '#6366f130',
    selectionForeground: '#ffffff',
    black: '#18181b',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#e4e4e7',
    brightBlack: '#3f3f46',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#fafafa',
  },
  fontFamily: "'Cascadia Mono', 'Cascadia Code', 'Consolas', monospace",
  fontSize: 12,
  // Must stay 1.0. A non-integer line height makes the device-pixel cell height
  // fractional whenever devicePixelRatio isn't 1 (Windows display scaling of
  // 125%/150% is the common case), so rows no longer land on pixel boundaries
  // and the renderer leaves stale cells — the ghosting a heavy TUI like Claude
  // Code shows on scroll and tab switches. See xterm.js issues #967 and #992.
  lineHeight: 1.0,
  cursorBlink: true,
  cursorStyle: 'bar' as const,
  cursorWidth: 2,
  scrollback: 5000,
  // The theme background is opaque (#09090b). Leaving transparency on forces the
  // renderer into its non-opaque path, which does not fully clear cells and
  // leaves ghost characters when scrolling a heavy TUI like Claude Code. It also
  // defeats the WebGL renderer's fast opaque clear, so it must stay off.
  allowTransparency: false,
};

interface CachedTerminal {
  term: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  webgl: WebglAddon | null;
  cleanup: () => void;
}

const cache = new Map<string, CachedTerminal>();
const busyState = new Map<string, {
  lastUserInputTime: number;
  busyTimer: ReturnType<typeof setTimeout> | null;
  waitingTimer: ReturnType<typeof setTimeout> | null;
  dataAccumResetTimer: ReturnType<typeof setTimeout> | null;
  isBusy: boolean;
  dataAccum: number;
}>();

export function getOrCreateTerminal(terminalId: string, projectId: string): CachedTerminal {
  const existing = cache.get(terminalId);
  if (existing) return existing;

  const term = new Terminal(XTERM_OPTIONS);
  const fitAddon = new FitAddon();
  const searchAddon = new SearchAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(new WebLinksAddon((_event, uri) => {
    window.mekan.shell.openExternal(uri);
  }));
  term.loadAddon(searchAddon);

  const store = useTerminalsStore.getState;

  const state = {
    lastUserInputTime: 0,
    busyTimer: null as ReturnType<typeof setTimeout> | null,
    waitingTimer: null as ReturnType<typeof setTimeout> | null,
    dataAccumResetTimer: null as ReturnType<typeof setTimeout> | null,
    isBusy: false,
    dataAccum: 0,
  };
  busyState.set(terminalId, state);

  function clearBusy() {
    if (!state.isBusy) return;
    state.isBusy = false;
    term.options.theme = { ...term.options.theme, cursor: CURSOR_COLOR, cursorAccent: '#09090b' };
    store().setBusy(projectId, terminalId, false);
  }

  term.attachCustomKeyEventHandler((e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'v') {
      if (e.type === 'keydown') {
        e.preventDefault();
        window.mekan.terminal.pasteImage(terminalId).then((result) => {
          if (result?.text) term.paste(result.text);
        }).catch(() => navigator.clipboard.readText().then((t) => { if (t) term.paste(t); }));
      }
      return false;
    }
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && e.key.toLowerCase() === 'c' && term.hasSelection()) {
      navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      return false;
    }
    if (e.ctrlKey && e.key === 'Enter') {
      window.mekan.terminal.write(terminalId, '\n');
      return false;
    }
    return true;
  });

  term.onData((data) => {
    window.mekan.terminal.write(terminalId, data);

    // xterm replies to the app on its own — focus in/out reports (DECSET 1004,
    // which Claude Code enables) arrive here whenever a pane is switched to.
    // They are not the user doing anything.
    if (FOCUS_REPORTS.has(data)) return;

    state.lastUserInputTime = Date.now();

    // A correlated Claude session is authoritative; typing must not clear a
    // status the next scan would just restore.
    const terminal = store().getTerminals(projectId).find((t) => t.id === terminalId);
    if (terminal?.claudeStatus) return;

    clearBusy();
    if (state.waitingTimer) clearTimeout(state.waitingTimer);
    store().setWaiting(projectId, terminalId, false);
  });

  term.onTitleChange((title) => {
    const claudeTitle = parseClaudeTitle(title);
    if (claudeTitle) store().setClaudeTitle(projectId, terminalId, claudeTitle);
  });

  const removeDataListener = window.mekan.terminal.onData(terminalId, (data) => {
    term.write(data);

    if (data.length < 10000 && data.includes('/')) {
      const stripped = data.replace(ANSI_RE, '');
      const percent = parseContextUsage(stripped);
      if (percent !== null) {
        store().setClaudeContext(projectId, terminalId, percent);
      }
    }

    const isUserTyping = (Date.now() - state.lastUserInputTime) < TYPING_SUPPRESS_MS;
    if (isUserTyping) return;

    // A correlated Claude session reports its own state; the throughput
    // heuristic would only fight it.
    const terminal = store().getTerminals(projectId).find((t) => t.id === terminalId);
    if (terminal?.claudeStatus) return;

    state.dataAccum += data.length;
    if (!state.dataAccumResetTimer) {
      state.dataAccumResetTimer = setTimeout(() => {
        state.dataAccum = 0;
        state.dataAccumResetTimer = null;
      }, DATA_WINDOW_MS);
    }

    if (state.dataAccum >= DATA_THRESHOLD) {
      if (!state.isBusy) {
        state.isBusy = true;
        term.options.theme = { ...term.options.theme, cursor: 'transparent', cursorAccent: 'transparent' };
        store().setBusy(projectId, terminalId, true);
      }
      if (state.waitingTimer) clearTimeout(state.waitingTimer);
      store().setWaiting(projectId, terminalId, false);
      if (state.busyTimer) clearTimeout(state.busyTimer);
      state.busyTimer = setTimeout(() => {
        clearBusy();
        state.waitingTimer = setTimeout(() => {
          store().setWaiting(projectId, terminalId, true);
        }, WAITING_DELAY_MS);
      }, 800);
    }
  });

  // Retained output replayed by the main process when this window adopts the
  // terminal. Written straight through: it is history the user has already
  // seen, so it must not drive the busy heuristic or a notification.
  const removeReplayListener = window.mekan.terminal.onReplay(terminalId, (data) => {
    term.write(data);
  });

  const removeStatusListener = window.mekan.terminal.onStatus(terminalId, (status, exitCode) => {
    store().updateStatus(projectId, terminalId, status, exitCode);
    if (status === 'exited') {
      clearBusy();
      if (state.waitingTimer) clearTimeout(state.waitingTimer);
      store().setWaiting(projectId, terminalId, false);
    }
  });

  // Claim this terminal for this window now that every listener is live. When
  // the terminal already belongs here this is a no-op; when it was just handed
  // over from another window, main replays the retained output and the current
  // status, so nothing is missed by attaching only after subscribing.
  window.mekan.terminal.attach(terminalId);

  function cleanup() {
    if (state.busyTimer) clearTimeout(state.busyTimer);
    if (state.waitingTimer) clearTimeout(state.waitingTimer);
    if (state.dataAccumResetTimer) clearTimeout(state.dataAccumResetTimer);
    removeDataListener();
    removeReplayListener();
    removeStatusListener();
    // The WebGL renderer's dispose can throw during teardown; swallow it so the
    // cache and derived state are always cleared and the terminal is fully gone.
    try {
      term.dispose();
    } catch { /* renderer already torn down */ }
    cache.delete(terminalId);
    busyState.delete(terminalId);
  }

  const entry: CachedTerminal = { term, fitAddon, searchAddon, webgl: null, cleanup };
  cache.set(terminalId, entry);
  return entry;
}

/**
 * Attach the WebGL renderer, which repaints to a single canvas instead of the
 * per-cell DOM the default renderer uses. The DOM renderer leaves stale tiles in
 * Electron's compositor when the terminal element is reparented between panes on
 * a tab switch, and ghost cells when scrolling — the "dirt" the user cleared with
 * Ctrl+L. Must run after term.open(), so the caller invokes it once the element
 * exists. Idempotent per terminal. On context loss (GPU reset, too many live
 * canvases) it disposes itself and falls back to the DOM renderer rather than
 * leaving a blank pane.
 */
export function enableWebgl(terminalId: string) {
  const entry = cache.get(terminalId);
  if (!entry || entry.webgl || !entry.term.element) return;
  try {
    const addon = new WebglAddon();
    addon.onContextLoss(() => {
      addon.dispose();
      entry.webgl = null;
    });
    entry.term.loadAddon(addon);
    entry.webgl = addon;
  } catch {
    // WebGL unavailable (e.g. software rendering); keep the DOM renderer.
  }
}

export function destroyTerminal(terminalId: string) {
  const entry = cache.get(terminalId);
  if (entry) entry.cleanup();
}

export function pasteToTerminal(terminalId: string, projectId: string, text: string) {
  const cached = cache.get(terminalId);
  if (cached) {
    cached.term.paste(text);
  } else {
    getOrCreateTerminal(terminalId, projectId).term.paste(text);
  }
}

export function markUserInput(terminalId: string) {
  const state = busyState.get(terminalId);
  if (state) state.lastUserInputTime = Date.now();
}
