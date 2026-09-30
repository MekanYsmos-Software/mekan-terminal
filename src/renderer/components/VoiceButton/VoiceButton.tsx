import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpeechEvent } from '@shared/types';
import { useSpeechStore } from '../../stores/speech';

interface VoiceButtonProps {
  /** The terminal this button dictates into. */
  terminalId: string;
  onResult?: (text: string) => void;
  disabled?: boolean;
  variant?: 'header' | 'composer';
}

/**
 * Per-pane microphone button. Dictates speech into its own terminal using the
 * native Windows recognizer driven by the main process; recognized phrases are
 * written straight to the pty as they arrive. Only one pane records at a time
 * (coordinated via the speech store).
 */
export default function VoiceButton({
  terminalId,
  onResult,
  disabled = false,
  variant = 'header',
}: VoiceButtonProps) {
  const recordingId = useSpeechStore((s) => s.recordingTerminalId);
  const setRecording = useSpeechStore((s) => s.setRecording);
  const recording = recordingId === terminalId;
  const [micBlocked, setMicBlocked] = useState(false);
  const unsubRef = useRef<(() => void) | null>(null);

  const cleanup = useCallback(() => {
    unsubRef.current?.();
    unsubRef.current = null;
  }, []);

  const clearIfOurs = useCallback(() => {
    if (useSpeechStore.getState().recordingTerminalId === terminalId) setRecording(null);
    setMicBlocked(false);
    cleanup();
  }, [terminalId, setRecording, cleanup]);

  const start = useCallback(async () => {
    setMicBlocked(false);
    setRecording(terminalId);

    unsubRef.current = window.mekan.speech.onEvent((event: SpeechEvent) => {
      switch (event.type) {
        case 'result':
          if (onResult) onResult(event.text);
          else window.mekan.terminal.write(terminalId, event.text + ' ');
          break;
        case 'no-audio':
          setMicBlocked(true);
          break;
        case 'error':
        case 'stopped':
          clearIfOurs();
          break;
      }
    });

    const ok = await window.mekan.speech.start();
    if (!ok) clearIfOurs();
  }, [terminalId, onResult, setRecording, clearIfOurs]);

  useEffect(() => cleanup, [cleanup]);

  function handleClick(e: React.MouseEvent) {
    e.stopPropagation();
    if (disabled) return;
    if (recording) window.mekan.speech.stop();
    else start();
  }

  const title = micBlocked
    ? 'No audio — allow the microphone for this app in your antivirus'
    : recording
      ? 'Stop dictation'
      : onResult
        ? 'Dictate voice into this message'
        : 'Dictate voice into this terminal';

  return (
    <button
      type="button"
      onClick={handleClick}
      title={title}
      disabled={disabled}
      className={`${variant === 'composer' ? 'h-8 w-8' : 'h-5 w-5'} flex items-center justify-center rounded transition-all disabled:cursor-not-allowed disabled:opacity-30 ${
        recording
          ? micBlocked
            ? 'text-amber-400 bg-amber-500/15'
            : 'text-red-400 bg-red-500/15 hover:bg-red-500/25'
          : 'text-zinc-600 hover:text-white hover:bg-surface-3'
      }`}
    >
      {recording ? (
        <span className={`w-2 h-2 rounded-sm animate-pulse ${micBlocked ? 'bg-amber-400' : 'bg-red-400'}`} />
      ) : (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
          <rect x="6" y="1" width="4" height="8" rx="2" stroke="currentColor" strokeWidth="1.4" />
          <path d="M4 7a4 4 0 0 0 8 0M8 11v3M6 14h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      )}
    </button>
  );
}
