import { describe, it, expect } from 'vitest';
import { toSnapshot, fromSnapshot } from './terminal-snapshot';
import type { TerminalInstance } from './types';

const instance: TerminalInstance = {
  id: 'term-3',
  projectId: 'proj-a',
  status: 'running',
  exitCode: null,
  cwd: 'C:\\Projetos\\app',
  shell: 'pwsh',
  isServer: false,
  name: 'PS 1',
  nameSource: 'auto',
  createdAt: 1700000000000,
  busy: true,
  waiting: false,
  claudeStatus: 'busy',
  claudeSessionId: 'sess-1',
  claudeTitle: 'Fixing the build',
};

describe('toSnapshot', () => {
  it('keeps the identity and display fields', () => {
    expect(toSnapshot(instance)).toEqual({
      id: 'term-3',
      projectId: 'proj-a',
      status: 'running',
      exitCode: null,
      cwd: 'C:\\Projetos\\app',
      shell: 'pwsh',
      isServer: false,
      name: 'PS 1',
      nameSource: 'auto',
      createdAt: 1700000000000,
    });
  });

  it('drops derived Claude state, which the receiving window rebuilds', () => {
    const snapshot = toSnapshot(instance) as Record<string, unknown>;
    expect(snapshot.claudeStatus).toBeUndefined();
    expect(snapshot.claudeSessionId).toBeUndefined();
    expect(snapshot.busy).toBeUndefined();
  });
});

describe('fromSnapshot', () => {
  it('rebuilds an instance with derived state reset', () => {
    expect(fromSnapshot(toSnapshot(instance))).toEqual({
      id: 'term-3',
      projectId: 'proj-a',
      status: 'running',
      exitCode: null,
      cwd: 'C:\\Projetos\\app',
      shell: 'pwsh',
      isServer: false,
      name: 'PS 1',
      nameSource: 'auto',
      createdAt: 1700000000000,
      busy: false,
      waiting: false,
    });
  });

  it('round-trips the snapshot fields unchanged', () => {
    const snapshot = toSnapshot(instance);
    expect(toSnapshot(fromSnapshot(snapshot))).toEqual(snapshot);
  });
});
