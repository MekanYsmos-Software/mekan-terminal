import { spawn as spawnChild } from 'child_process';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import type { CodexSession, CodexThreadStatus } from '@shared/types';
import { canonicalPath } from '@shared/path-normalize';
import { findCodex } from './pty-manager';

const POLL_MS = 1500;
const REQUEST_TIMEOUT_MS = 5000;
const RESTART_DELAY_MS = 5000;

type JsonRpcMessage = {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
};

type Thread = {
  id: string;
  sessionId?: string;
  cwd: string;
  status: CodexThreadStatus;
  name: string | null;
  preview: string;
  updatedAt: number;
  recencyAt: number | null;
  source?: unknown;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

let proc: ChildProcessWithoutNullStreams | null = null;
let buffer = '';
let nextId = 1;
let pending = new Map<number, Pending>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let initialized = false;
let scanInFlight = false;
let sender: ((sessions: CodexSession[]) => void) | null = null;

function codexCommand(): { exe: string; args: string[] } | null {
  const codex = findCodex();
  if (!codex) return null;
  if (process.platform === 'win32' && codex.toLowerCase().endsWith('.cmd')) {
    return { exe: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', codex, 'app-server'] };
  }
  return { exe: codex, args: ['app-server'] };
}

function cleanupPending(error: Error) {
  for (const request of pending.values()) {
    clearTimeout(request.timer);
    request.reject(error);
  }
  pending = new Map();
}

function stopProcess() {
  if (!proc) return;
  const current = proc;
  proc = null;
  initialized = false;
  try {
    current.kill();
  } catch {
    // already exited
  }
}

function scheduleRestart() {
  if (!sender || restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    ensureProcess();
  }, RESTART_DELAY_MS);
}

function request(method: string, params: unknown): Promise<unknown> {
  if (!proc) return Promise.reject(new Error('codex app-server is not running'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`codex app-server request timed out: ${method}`));
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    proc?.stdin.write(`${JSON.stringify({ method, id, params })}\n`);
  });
}

function sendNotification(method: string) {
  proc?.stdin.write(`${JSON.stringify({ method })}\n`);
}

function mapStatus(status: CodexThreadStatus): CodexSession['status'] {
  if (status.type === 'active') {
    if (status.activeFlags.includes('waitingOnApproval')) return 'waiting-on-approval';
    if (status.activeFlags.includes('waitingOnUserInput')) return 'waiting-on-user';
    return 'active';
  }
  if (status.type === 'systemError') return 'error';
  return 'idle';
}

function toSession(thread: Thread): CodexSession | null {
  if (!thread.id || !thread.cwd || !thread.status) return null;
  const title = thread.name?.trim() || thread.preview?.trim() || null;
  return {
    threadId: thread.id,
    sessionId: thread.sessionId || thread.id,
    cwd: thread.cwd,
    status: mapStatus(thread.status),
    title,
    updatedAt: Number(thread.recencyAt ?? thread.updatedAt) || 0,
  };
}

async function poll() {
  if (!sender || !initialized || scanInFlight) return;
  scanInFlight = true;
  try {
    const result = await request('thread/list', {
      archived: false,
      limit: 100,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      sourceKinds: ['cli', 'appServer', 'vscode'],
      useStateDbOnly: true,
    });
    const threads = Array.isArray((result as { data?: unknown[] })?.data)
      ? (result as { data: Thread[] }).data
      : [];
    const seen = new Set<string>();
    const sessions = threads
      .map(toSession)
      .filter((s): s is CodexSession => {
        if (!s) return false;
        const key = `${canonicalPath(s.cwd)}:${s.threadId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    sender(sessions);
  } catch {
    // Keep the renderer's last known status and let terminal heuristics fill gaps.
  } finally {
    scanInFlight = false;
  }
}

function handleMessage(message: JsonRpcMessage) {
  if (message.id != null) {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message || 'codex app-server error'));
    else request.resolve(message.result);
    return;
  }

  if (message.method === 'thread/status/changed') {
    poll();
  }
}

function ensureProcess() {
  if (proc) return;
  const command = codexCommand();
  if (!command) return;

  proc = spawnChild(command.exe, command.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: process.env,
  });

  proc.stdout.setEncoding('utf-8');
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try {
        handleMessage(JSON.parse(line));
      } catch {
        // malformed or partial output; ignore
      }
    }
  });

  proc.on('exit', () => {
    proc = null;
    initialized = false;
    buffer = '';
    cleanupPending(new Error('codex app-server exited'));
    scheduleRestart();
  });
  proc.on('error', () => {
    stopProcess();
    cleanupPending(new Error('codex app-server failed'));
    scheduleRestart();
  });

  request('initialize', {
    clientInfo: { name: 'mekan-terminal', title: 'Mekan Terminal', version: '0.1.21' },
    capabilities: {
      experimentalApi: true,
      requestAttestation: false,
      optOutNotificationMethods: null,
      extensions: null,
    },
  })
    .then(() => {
      initialized = true;
      sendNotification('initialized');
      poll();
    })
    .catch(() => {
      stopProcess();
      scheduleRestart();
    });
}

export function startScanning(send: (sessions: CodexSession[]) => void) {
  sender = send;
  ensureProcess();
  if (!pollTimer) pollTimer = setInterval(poll, POLL_MS);
}

export function stopScanning() {
  sender = null;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  cleanupPending(new Error('codex session scanner stopped'));
  stopProcess();
}
