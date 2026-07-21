import { spawn as cpSpawn, ChildProcess } from 'child_process';
import { BrowserWindow } from 'electron';
import { findClaude } from './pty-manager';
import readline from 'readline';

interface ClaudeEntry {
  id: string;
  projectId: string;
  process: ChildProcess | null;
  sessionId: string;
  cwd: string;
  win: BrowserWindow;
  status: 'idle' | 'streaming' | 'dead';
  streamingText: string;
}

const instances = new Map<string, ClaudeEntry>();
let counter = 0;

function launchProcess(entry: ClaudeEntry, resume: boolean) {
  const claudePath = findClaude();
  if (!claudePath) throw new Error('Claude CLI not found');

  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
  ];

  if (resume) {
    args.push('--resume', entry.sessionId);
  } else {
    args.push('--session-id', entry.sessionId);
  }

  const proc = cpSpawn(claudePath, args, {
    cwd: entry.cwd,
    env: { ...process.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  entry.process = proc;
  entry.streamingText = '';

  const { id, win } = entry;
  const rl = readline.createInterface({ input: proc.stdout! });

  rl.on('line', (line) => {
    if (win.isDestroyed()) return;
    try {
      const event = JSON.parse(line);
      if (event.type === 'system' && event.subtype?.startsWith('hook')) return;

      if (event.type === 'stream_event') {
        const inner = event.event;
        if (!inner) return;

        if (inner.type === 'content_block_delta' && inner.delta?.type === 'text_delta') {
          entry.streamingText += inner.delta.text;
          win.webContents.send(`claude:event:${id}`, {
            type: 'text',
            text: entry.streamingText,
            partial: true,
          });
        } else if (inner.type === 'content_block_start' && inner.content_block?.type === 'tool_use') {
          win.webContents.send(`claude:event:${id}`, {
            type: 'tool_use',
            tool: inner.content_block.name,
            input: inner.content_block.input || {},
          });
        } else if (inner.type === 'content_block_delta' && inner.delta?.type === 'input_json_delta') {
          // tool input streaming — ignore for now, we get full input from assistant event
        }
      } else if (event.type === 'assistant') {
        entry.status = 'streaming';
        const content = event.message?.content;
        if (!content || !Array.isArray(content)) return;

        for (const block of content) {
          if (block.type === 'text') {
            entry.streamingText = block.text;
            win.webContents.send(`claude:event:${id}`, {
              type: 'text',
              text: block.text,
              partial: !event.message.stop_reason,
            });
          } else if (block.type === 'tool_use') {
            win.webContents.send(`claude:event:${id}`, {
              type: 'tool_use',
              tool: block.name,
              input: block.input,
            });
          } else if (block.type === 'tool_result') {
            win.webContents.send(`claude:event:${id}`, {
              type: 'tool_result',
              tool: block.name || '',
              output: typeof block.content === 'string' ? block.content : JSON.stringify(block.content),
            });
          }
        }
      } else if (event.type === 'system' && event.subtype === 'init') {
        if (event.session_id) entry.sessionId = event.session_id;
        win.webContents.send(`claude:event:${id}`, {
          type: 'init',
          sessionId: entry.sessionId,
          tools: event.tools || [],
        });
      } else if (event.type === 'result') {
        entry.status = 'idle';
        entry.streamingText = '';
        win.webContents.send(`claude:event:${id}`, {
          type: 'done',
          cost: event.total_cost_usd,
          duration: event.duration_ms,
        });
        console.log('[claude-result]', JSON.stringify(event));
      } else {
        console.log('[claude-event]', event.type, event.subtype, JSON.stringify(event).slice(0, 500));
      }
    } catch {
      // malformed JSON line
    }
  });

  proc.on('exit', () => {
    entry.process = null;
    if (entry.status === 'streaming') {
      entry.status = 'idle';
      win.webContents.send(`claude:event:${id}`, {
        type: 'done',
        cost: 0,
        duration: 0,
      });
    }
  });

  proc.stderr?.on('data', () => {});
}

export function spawnClaude(
  projectId: string,
  cwd: string,
  win: BrowserWindow,
  resumeSessionId?: string
): string {
  const id = `claude-${++counter}`;
  const sessionId = resumeSessionId || crypto.randomUUID();

  const entry: ClaudeEntry = {
    id,
    projectId,
    process: null,
    sessionId,
    cwd,
    win,
    status: 'idle',
    streamingText: '',
  };

  instances.set(id, entry);
  launchProcess(entry, !!resumeSessionId);
  return id;
}

export function sendMessage(id: string, message: string) {
  const entry = instances.get(id);
  if (!entry || entry.status === 'dead') return;

  if (!entry.process || entry.process.exitCode !== null) {
    launchProcess(entry, true);
  }

  const payload = JSON.stringify({
    type: 'user',
    message: { role: 'user', content: message },
    parent_tool_use_id: null,
  }) + '\n';
  entry.process!.stdin?.write(payload);
  entry.status = 'streaming';
}

export function abort(id: string) {
  const entry = instances.get(id);
  if (!entry) return;
  try {
    entry.process?.kill('SIGTERM');
  } catch {
    // already dead
  }
  entry.status = 'idle';
  entry.process = null;
}

export function kill(id: string) {
  const entry = instances.get(id);
  if (entry) {
    entry.status = 'dead';
    try {
      entry.process?.kill('SIGKILL');
    } catch {
      // already dead
    }
  }
  instances.delete(id);
}

export function getSessionId(id: string): string | null {
  return instances.get(id)?.sessionId ?? null;
}

export function killAll() {
  for (const [id] of instances) {
    kill(id);
  }
}
