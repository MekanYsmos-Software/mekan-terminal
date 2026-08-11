import { describe, it, expect, beforeEach } from 'vitest';
import { createWindowRegistry, type WindowRegistry } from './window-registry';

describe('createWindowRegistry', () => {
  let reg: WindowRegistry;

  beforeEach(() => {
    reg = createWindowRegistry();
    reg.add({ id: 1, kind: 'main' });
  });

  it('reports the main window id', () => {
    expect(reg.mainWindowId()).toBe(1);
  });

  it('returns null for the main window id when there is none', () => {
    const empty = createWindowRegistry();
    expect(empty.mainWindowId()).toBeNull();
  });

  it('defaults ownership of an unassigned project to the main window', () => {
    expect(reg.ownerOf('proj-a')).toBe(1);
    expect(reg.owners()).toEqual({});
  });

  it('records explicit ownership', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    expect(reg.ownerOf('proj-a')).toBe(2);
    expect(reg.owners()).toEqual({ 'proj-a': 2 });
  });

  it('drops explicit ownership when set back to the main window', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    reg.setOwner('proj-a', 1);
    expect(reg.owners()).toEqual({});
    expect(reg.ownerOf('proj-a')).toBe(1);
  });

  it('clears ownership explicitly', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    reg.clearOwner('proj-a');
    expect(reg.ownerOf('proj-a')).toBe(1);
  });

  it('releases projects owned by a window when it is removed', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    reg.setOwner('proj-a', 2);
    reg.remove(2);
    expect(reg.get(2)).toBeUndefined();
    expect(reg.owners()).toEqual({});
    expect(reg.ownerOf('proj-a')).toBe(1);
  });

  it('returns to the origin window when it is still open', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    expect(reg.returnTargetFor(2)).toBe(1);
  });

  it('falls back to the main window when the origin is gone', () => {
    reg.add({ id: 5, kind: 'main' });
    const other = createWindowRegistry();
    other.add({ id: 1, kind: 'main' });
    other.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 9 });
    expect(other.returnTargetFor(2)).toBe(1);
  });

  it('returns null for an unknown window', () => {
    expect(reg.returnTargetFor(42)).toBeNull();
  });

  it('lists every registered window', () => {
    reg.add({ id: 2, kind: 'project', projectId: 'proj-a', originWindowId: 1 });
    expect(reg.list().map((w) => w.id).sort()).toEqual([1, 2]);
  });
});
