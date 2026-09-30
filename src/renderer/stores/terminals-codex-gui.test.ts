import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./terminal-monitor', () => ({ destroyTerminal: vi.fn() }));

import { useCodexGuiStore } from './codex-gui';
import { useTerminalsStore } from './terminals';

const codexGui = {
  spawn: vi.fn().mockResolvedValue('codex-gui-1'),
  send: vi.fn(),
  interrupt: vi.fn(),
  respond: vi.fn(),
  restart: vi.fn(),
  kill: vi.fn(),
  attach: vi.fn(),
  onEvent: vi.fn(),
};
const terminal = {
  spawn: vi.fn(),
  kill: vi.fn(),
  restart: vi.fn(),
  getAvailableShells: vi.fn().mockResolvedValue([]),
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      mekan: {
        codexGui,
        terminal,
        claude: { spawn: vi.fn(), kill: vi.fn() },
        layout: { save: vi.fn(), load: vi.fn() },
        window: { reportSnapshot: vi.fn() },
      },
    },
  });
  useTerminalsStore.setState({ terminals: {}, availableShells: ['codex-gui'] });
  useCodexGuiStore.setState({ sessions: {} });
});

describe('Codex GUI terminal lifecycle', () => {
  it('spawns and closes Codex GUI through its manager', async () => {
    await useTerminalsStore.getState().spawnTerminal('project-1', 'C:\\Project', 'codex-gui');

    expect(codexGui.spawn).toHaveBeenCalledWith('project-1', 'C:\\Project');
    expect(terminal.spawn).not.toHaveBeenCalled();
    expect(useTerminalsStore.getState().terminals['project-1'][0]).toMatchObject({
      id: 'codex-gui-1', shell: 'codex-gui', name: 'Codex GUI 1',
    });

    useCodexGuiStore.getState().ensureSession('codex-gui-1');
    useTerminalsStore.getState().removeTerminal('project-1', 'codex-gui-1');

    expect(codexGui.kill).toHaveBeenCalledWith('codex-gui-1');
    expect(terminal.kill).not.toHaveBeenCalled();
    expect(useCodexGuiStore.getState().sessions['codex-gui-1']).toBeUndefined();
  });
});
