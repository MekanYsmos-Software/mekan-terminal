import { create } from 'zustand';
import type { ClaudeUsageData } from '@shared/types';

interface ClaudeUsageStore {
  data: ClaudeUsageData | null;
  loading: boolean;
  fetch: () => Promise<void>;
}

export const useClaudeUsageStore = create<ClaudeUsageStore>((set, get) => ({
  data: null,
  loading: false,
  fetch: async () => {
    if (get().loading) return;
    set({ loading: true });
    try {
      const result = await window.mekan.claudeUsage.fetch();
      if (result) set({ data: result });
    } finally {
      set({ loading: false });
    }
  },
}));
