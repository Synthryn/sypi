import type { TerminalMode } from "./mode-lease.ts";

export type StdioTerminalMode = "alternateScreen" | "bracketedPaste" | "cursor" | "mouse";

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
