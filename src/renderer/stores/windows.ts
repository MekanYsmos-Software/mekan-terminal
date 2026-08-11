import { create } from 'zustand';
import type { WindowOwnership } from '@shared/types';

interface WindowsState {
  selfWindowId: number | null;
  mainWindowId: number | null;
  /** projectId → owning windowId. Absent means the main window owns it. */
  owners: Record<string, number>;

  init(): Promise<void>;
  setOwnership(state: WindowOwnership): void;
  ownerOf(projectId: string): number | null;
  isOwnedByOtherWindow(projectId: string): boolean;
}

export const useWindowsStore = create<WindowsState>((set, get) => ({
  selfWindowId: null,
  mainWindowId: null,
  owners: {},

  async init() {
    const state = await window.mekan.window.ownership();
    set({
      selfWindowId: state.selfWindowId,
      mainWindowId: state.mainWindowId,
      owners: state.owners,
    });
  },

  setOwnership(state) {
    set({
      selfWindowId: state.selfWindowId,
      mainWindowId: state.mainWindowId,
      owners: state.owners,
    });
  },

  ownerOf(projectId) {
    const { owners, mainWindowId } = get();
    return owners[projectId] ?? mainWindowId;
  },

  isOwnedByOtherWindow(projectId) {
    const { selfWindowId } = get();
    if (selfWindowId === null) return false;
    const owner = get().ownerOf(projectId);
    return owner !== null && owner !== selfWindowId;
  },
}));
