import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../TerminalPane/TerminalPane', () => ({ default: () => null }));
vi.mock('../FilesView/FilesView', () => ({ default: () => null }));
vi.mock('../../stores/projects', () => ({
  useProjectsStore: (selector: (state: any) => any) => selector({
    projects: [{ id: 'project-1', name: 'Project', path: 'C:\\Project' }],
    activeProjectId: 'project-1',
  }),
}));
vi.mock('../../stores/terminals', () => ({
  useTerminalsStore: (selector: (state: any) => any) => selector({
    terminals: { 'project-1': [] },
    availableShells: ['pwsh', 'wsl', 'codex', 'codex-gui'],
    spawnTerminal: () => undefined,
    restoreTerminals: () => undefined,
    loadShells: () => undefined,
  }),
}));
vi.mock('../../stores/windows', () => ({
  useWindowsStore: (selector: (state: any) => any) => selector({
    selfWindowId: 1,
    mainWindowId: 1,
    owners: {},
  }),
}));
vi.mock('../../stores/git', () => ({
  useGitStore: (selector: (state: any) => any) => selector({
    worktrees: [],
    refreshWorktrees: () => undefined,
  }),
}));
vi.mock('../../stores/tasks', () => ({
  useTasksStore: (selector: (state: any) => any) => selector({
    tasks: { 'project-1': [] },
    loadTasks: () => undefined,
  }),
}));
vi.mock('../../stores/files', () => ({
  useFilesStore: (selector: (state: any) => any) => selector({
    view: 'terminals',
    setView: () => undefined,
  }),
}));

beforeAll(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => undefined,
    },
  });
});

describe('TerminalGrid terminal launch choices', () => {
  it('keeps both the Codex TUI and Codex GUI out of the launcher', async () => {
    const { default: TerminalGrid } = await import('./TerminalGrid');

    const html = renderToStaticMarkup(createElement(TerminalGrid));

    expect(html).toContain('PowerShell');
    expect(html).toContain('WSL');
    expect(html).not.toContain('Codex GUI');
    expect(html).not.toMatch(/>Codex<\/button>/);
  });
});
