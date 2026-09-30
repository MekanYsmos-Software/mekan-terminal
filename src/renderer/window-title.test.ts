import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const project = {
  id: 'project-1',
  name: 'Project Alpha',
  path: 'C:\\Project Alpha',
};

const terminal = {
  id: 'terminal-1',
  projectId: project.id,
  status: 'running',
  exitCode: null,
  cwd: project.path,
  shell: 'codex',
  isServer: false,
  name: 'Codex 1',
  createdAt: 0,
  busy: false,
  waiting: false,
  codexTitle: 'Fix checkout flow',
};

vi.mock('./components/Sidebar/Sidebar', () => ({ default: () => null }));
vi.mock('./components/TerminalGrid/TerminalGrid', () => ({ default: () => null }));
vi.mock('./components/GitPanel/GitPanel', () => ({ default: () => null }));
vi.mock('./components/ServerTerminalPopup/ServerTerminalPopup', () => ({ default: () => null }));

vi.mock('./stores/git', () => ({
  useGitStore: (selector: (state: any) => any) => selector({
    panelOpen: false,
    setPanel: () => undefined,
  }),
}));

vi.mock('./stores/projects', () => ({
  useProjectsStore: (selector: (state: any) => any) => selector({
    projects: [project],
    activeProjectId: project.id,
    load: () => Promise.resolve(),
    setActiveProject: () => undefined,
  }),
}));

vi.mock('./stores/terminals', () => ({
  useTerminalsStore: (selector: (state: any) => any) => selector({
    terminals: { [project.id]: [terminal] },
  }),
}));

vi.mock('./stores/windows', () => ({
  useWindowsStore: () => undefined,
}));

describe('window title bars', () => {
  it('keeps the main window title fixed when a project and agent session are active', async () => {
    const { default: App } = await import('./App');

    const html = renderToStaticMarkup(createElement(App));

    expect(html).toContain('uppercase truncate max-w-[60vw]">Mekan Terminal</span>');
  });

  it('keeps the detached project window title fixed when an agent session is active', async () => {
    const { default: ProjectWindowApp } = await import('./ProjectWindowApp');

    const html = renderToStaticMarkup(createElement(ProjectWindowApp, { projectId: project.id }));

    expect(html).toContain('tracking-wide truncate">Mekan Terminal</span>');
  });
});
