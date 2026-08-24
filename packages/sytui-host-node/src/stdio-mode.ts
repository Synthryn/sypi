import type { TerminalMode } from "./mode-lease.ts";

const ALTERNATE_SCREEN_ENABLE = "\u001b[?1049h";
const ALTERNATE_SCREEN_DISABLE = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const MOUSE_ENABLE = "\u001b[?1002h\u001b[?1006h";
const MOUSE_DISABLE = "\u001b[?1006l\u001b[?1002l";
const BRACKETED_PASTE_ENABLE = "\u001b[?2004h";
const BRACKETED_PASTE_DISABLE = "\u001b[?2004l";

export type StdioTerminalMode = "alternateScreen" | "bracketedPaste" | "cursor" | "mouse";

interface StdioTerminalModeSequences {
  readonly disable: string;
  readonly enable: string;
}

export const MODE_SEQUENCES: Readonly<Record<StdioTerminalMode, StdioTerminalModeSequences>> =
  Object.freeze({
    alternateScreen: Object.freeze({
      disable: ALTERNATE_SCREEN_DISABLE,
      enable: ALTERNATE_SCREEN_ENABLE,
    }),
    bracketedPaste: Object.freeze({
      disable: BRACKETED_PASTE_DISABLE,
      enable: BRACKETED_PASTE_ENABLE,
    }),
    cursor: Object.freeze({ disable: CURSOR_SHOW, enable: CURSOR_HIDE }),
    mouse: Object.freeze({ disable: MOUSE_DISABLE, enable: MOUSE_ENABLE }),
  });

export function toTerminalMode(mode: StdioTerminalMode): TerminalMode {
  switch (mode) {
    case "alternateScreen":
      return "alternate-screen";
    case "bracketedPaste":
      return "bracketed-paste";
    case "cursor":
      return "cursor";
    case "mouse":
      return "mouse";
  }
}

export function fromTerminalMode(mode: TerminalMode): StdioTerminalMode | null {
  switch (mode) {
    case "alternate-screen":
      return "alternateScreen";
    case "bracketed-paste":
      return "bracketedPaste";
    case "cursor":
      return "cursor";
    case "mouse":
      return "mouse";
    case "raw":
    case "focus":
      return null;
  }
}
