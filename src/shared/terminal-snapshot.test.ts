import { describe, it, expect } from 'vitest';
import { toSnapshot, fromSnapshot } from './terminal-snapshot';
import { isRichChatShell, terminalDisplayName, type TerminalInstance } from './types';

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
  codexStatus: 'active',
  codexSessionId: 'codex-sess-1',
  codexTitle: 'Ignored Codex title',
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
    expect(snapshot.codexStatus).toBeUndefined();
    expect(snapshot.codexSessionId).toBeUndefined();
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

describe('terminalDisplayName', () => {
  it('uses a live Codex GUI title while preserving a manual name', () => {
    expect(terminalDisplayName({
      ...instance,
      name: 'Codex GUI 1',
      shell: 'codex-gui',
      nameSource: 'auto',
    }, 'Inspect image attachments')).toBe('Inspect image attachments');

    expect(terminalDisplayName({
      ...instance,
      name: 'My chat',
      shell: 'codex-gui',
      nameSource: 'user',
    }, 'Inspect image attachments')).toBe('My chat');
  });

  it('uses a Codex title when the name is automatic', () => {
    expect(terminalDisplayName({
      ...instance,
      name: 'Codex 1',
      shell: 'codex',
      claudeTitle: undefined,
      codexTitle: 'Fix terminal status',
    })).toBe('Fix terminal status');
  });

  it('keeps a user name ahead of agent titles', () => {
    expect(terminalDisplayName({
      ...instance,
      name: 'Deploy work',
      nameSource: 'user',
      codexTitle: 'Fix terminal status',
    })).toBe('Deploy work');
  });
});

describe('isRichChatShell', () => {
  it('recognizes graphical agent panes without treating terminal Codex as chat', () => {
    expect(isRichChatShell('claude')).toBe(true);
    expect(isRichChatShell('codex-gui')).toBe(true);
    expect(isRichChatShell('codex')).toBe(false);
    expect(isRichChatShell('pwsh')).toBe(false);
  });
});
