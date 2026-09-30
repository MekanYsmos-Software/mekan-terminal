import { Terminal, type ITerminalOptions, type ITerminalInitOnlyOptions } from 'xterm';
import { Unicode11Addon } from 'xterm-addon-unicode11';

export function createTerminalEmulator(options: ITerminalOptions & ITerminalInitOnlyOptions): Terminal {
  const terminal = new Terminal({ ...options, allowProposedApi: true });
  // The default Unicode 6 table treats many emoji as one cell. Modern TUIs
  // position them as two cells, so mismatched widths corrupt wrapping and
  // subsequent cursor-relative redraws. Configure this before replay or output.
  terminal.loadAddon(new Unicode11Addon());
  terminal.unicode.activeVersion = '11';
  return terminal;
}
