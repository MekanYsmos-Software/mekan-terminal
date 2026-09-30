import type { Terminal } from 'xterm';
import { createTerminalEmulator } from './terminal-emulator';
import { handleTerminalRedraw } from './terminal-redraw';
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from 'xterm-addon-web-links';
import { SearchAddon } from 'xterm-addon-search';
import { WebglAddon } from 'xterm-addon-webgl';
import { parseClaudeTitle, parseContextUsage } from '@shared/claude-title';
import { parseCodexTitle } from '@shared/codex-title';
import { useTerminalsStore } from './terminals';
import { SynchronizedOutput } from './synchronized-output';
import { getTerminalShortcutInput } from './terminal-key-input';
import { createTerminalLinkHandler } from './terminal-link-handler';
import { routeTerminalPaste } from './terminal-paste';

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
    background: '#0d0d11',
    foreground: '#d4d4d8',
    cursor: CURSOR_COLOR,
    cursorAccent: '#0d0d11',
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
  // A blinking cursor is distracting in TUIs that park it away from their
  // input box while rendering status updates (notably Codex). Applications may
  // also request blinking again through DECSCUSR, which is normalized below.
  cursorBlink: false,
  cursorStyle: 'bar' as const,
  cursorWidth: 2,
  // Do not leave an outlined cursor behind when focus moves to another pane.
  cursorInactiveStyle: 'none' as const,
  linkHandler: createTerminalLinkHandler((url) => window.mekan.shell.openExternal(url)),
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

  const term = createTerminalEmulator(XTERM_OPTIONS);
  const fitAddon = new FitAddon();
  const searchAddon = new SearchAddon();

  // Honor the cursor shape requested by terminal applications, but keep it
  // steady. Codex switches to a blinking block cursor while it is working and
  // parks that cursor in the output area, which looks like a rendering glitch.
  term.parser.registerCsiHandler({ intermediates: ' ', final: 'q' }, (params) => {
    const firstParam = params[0];
    const requestedStyle = Array.isArray(firstParam) ? firstParam[0] : firstParam;
    const style = requestedStyle ?? 0;
    term.options.cursorStyle = style >= 5
      ? 'bar'
      : style >= 3
        ? 'underline'
        : 'block';
    term.options.cursorBlink = false;
    return true;
  });

  term.loadAddon(fitAddon);
  term.loadAddon(new WebLinksAddon((_event, uri) => {
    window.mekan.shell.openExternal(uri);
  }));
  term.loadAddon(searchAddon);
  const synchronizedOutput = new SynchronizedOutput((data) => term.write(data));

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

  function recordUserInput() {
    state.lastUserInputTime = Date.now();

    // A correlated Claude session is authoritative; typing must not clear a
    // status the next scan would just restore.
    const terminal = store().getTerminals(projectId).find((item) => item.id === terminalId);
    if (terminal?.claudeStatus) return;

    clearBusy();
    if (state.waitingTimer) clearTimeout(state.waitingTimer);
    store().setWaiting(projectId, terminalId, false);
  }

  function paste(text: string) {
    const terminal = store().getTerminals(projectId).find((item) => item.id === terminalId);
    routeTerminalPaste(text, terminal?.shell, {
      write: (data) => window.mekan.terminal.write(terminalId, data),
      paste: (data) => term.paste(data),
      recordUserInput,
    });
  }

  term.attachCustomKeyEventHandler((e) => {
    const terminal = store().getTerminals(projectId).find((item) => item.id === terminalId);
    const isClaude = terminal?.shell === 'claude' || Boolean(terminal?.claudeStatus);
    if (handleTerminalRedraw(e, term, isClaude)) return false;
    if (e.ctrlKey && e.key.toLowerCase() === 'v') {
      if (e.type === 'keydown') {
        e.preventDefault();
        window.mekan.terminal.pasteImage(terminalId).then((result) => {
          if (result?.text) paste(result.text);
        }).catch(() => navigator.clipboard.readText().then((text) => { if (text) paste(text); }));
      }
      return false;
    }
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && e.key.toLowerCase() === 'c' && term.hasSelection()) {
      navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      return false;
    }
    const shortcutInput = getTerminalShortcutInput(e);
    if (shortcutInput !== null) {
      e.preventDefault();
      window.mekan.terminal.write(terminalId, shortcutInput);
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

    recordUserInput();
  });

  term.onTitleChange((title) => {
    const claudeTitle = parseClaudeTitle(title);
    if (claudeTitle) store().setClaudeTitle(projectId, terminalId, claudeTitle);
    const terminal = store().getTerminals(projectId).find((t) => t.id === terminalId);
    if (terminal?.shell === 'codex') {
      const codexTitle = parseCodexTitle(title);
      if (codexTitle) store().setCodexTitle(projectId, terminalId, codexTitle);
    }
  });

  const removeDataListener = window.mekan.terminal.onData(terminalId, (data) => {
    synchronizedOutput.push(data);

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
    synchronizedOutput.dispose();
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
export function enableWebgl(terminalId: string, projectId: string) {
  const entry = cache.get(terminalId);
  if (!entry || entry.webgl || !entry.term.element) return;
  const terminal = useTerminalsStore.getState().getTerminals(projectId).find((t) => t.id === terminalId);
  if (terminal?.shell === 'codex') return;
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
