export type WindowKind = 'main' | 'project';

export interface WindowRecord {
  id: number;
  kind: WindowKind;
  /** Set for `project` windows: the single project the window is dedicated to. */
  projectId?: string;
  /** Set for `project` windows: where the project goes back to on close. */
  originWindowId?: number;
}

export interface WindowRegistry {
  add(record: WindowRecord): void;
  remove(id: number): void;
  get(id: number): WindowRecord | undefined;
  list(): WindowRecord[];
  mainWindowId(): number | null;
  setOwner(projectId: string, windowId: number): void;
  clearOwner(projectId: string): void;
  ownerOf(projectId: string): number | null;
  owners(): Record<string, number>;
  returnTargetFor(windowId: number): number | null;
}

/**
 * Tracks open windows and which window owns which project. Ownership is
 * exclusive: a project belongs to exactly one window. Only non-main ownership
 * is stored — anything unlisted belongs to the main window, which keeps the
 * broadcast payload small and makes "no windows opened yet" the empty map.
 */
export function createWindowRegistry(): WindowRegistry {
  const windows = new Map<number, WindowRecord>();
  const ownership = new Map<string, number>();

  function mainWindowId(): number | null {
    for (const record of windows.values()) {
      if (record.kind === 'main') return record.id;
    }
    return null;
  }

  return {
    add(record) {
      windows.set(record.id, record);
    },

    remove(id) {
      windows.delete(id);
      for (const [projectId, windowId] of ownership) {
        if (windowId === id) ownership.delete(projectId);
      }
    },

    get(id) {
      return windows.get(id);
    },

    list() {
      return [...windows.values()];
    },

    mainWindowId,

    setOwner(projectId, windowId) {
      if (windowId === mainWindowId()) ownership.delete(projectId);
      else ownership.set(projectId, windowId);
    },

    clearOwner(projectId) {
      ownership.delete(projectId);
    },

    ownerOf(projectId) {
      return ownership.get(projectId) ?? mainWindowId();
    },

    owners() {
      return Object.fromEntries(ownership);
    },

    returnTargetFor(windowId) {
      const record = windows.get(windowId);
      if (!record) return null;
      if (record.originWindowId !== undefined && windows.has(record.originWindowId)) {
        return record.originWindowId;
      }
      return mainWindowId();
    },
  };
}
