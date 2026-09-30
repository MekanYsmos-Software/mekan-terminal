interface TerminalWithViewportInternals {
  _core?: {
    viewport?: {
      syncScrollArea(immediate?: boolean): void;
    };
  };
}

/**
 * Keep xterm's DOM scrollbar aligned with its logical buffer after reparenting.
 * xterm 5.3 does not expose this operation through its public Terminal API.
 */
export function syncTerminalViewport(terminal: unknown): void {
  const viewport = (terminal as TerminalWithViewportInternals)._core?.viewport;
  viewport?.syncScrollArea(true);
}
