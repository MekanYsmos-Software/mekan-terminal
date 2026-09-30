import { create } from 'zustand';

// Only one native recognizer runs at a time (the main process holds a single
// helper process). This store tracks which terminal owns the active dictation
// so panes coordinate: the recording pane keeps its button visible and injects
// results, while others stay idle.
interface SpeechState {
  recordingTerminalId: string | null;
  setRecording(terminalId: string | null): void;
}

export const useSpeechStore = create<SpeechState>((set) => ({
  recordingTerminalId: null,
  setRecording(terminalId) {
    set({ recordingTerminalId: terminalId });
  },
}));
