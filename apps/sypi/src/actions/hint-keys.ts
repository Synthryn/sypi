import { detectEnvironment, type SytuiEnvironment } from "@synthryn/sytui";

/** Chords VS Code keeps from its own terminal at default settings (measured in VSCodium). */
const VSCODE_KEEPS = new Set([
  "ctrl+e",
  "ctrl+f",
  "ctrl+g",
  "ctrl+j",
  "ctrl+k",
  "ctrl+n",
  "ctrl+p",
]);
/** Chords Ghostty keeps on Linux; its macOS defaults differ. */
const GHOSTTY_LINUX_KEEPS = new Set(["ctrl+,", "ctrl+enter"]);

function arrives(chord: string, env: SytuiEnvironment): boolean {
  const first = chord.split(" ", 1)[0] ?? "";
  const terminal = env.terminal.value;
  if (terminal === "vscode" && VSCODE_KEEPS.has(first)) return false;
  if (terminal === "ghostty" && process.platform === "linux" && GHOSTTY_LINUX_KEEPS.has(first))
    return false;
  // SyTUI infers the protocol from the terminal's name; no probe reply reaches it.
  return first !== "shift+enter" || env.keyboardProtocol.value === "kitty";
}

/** The chord a hint should name: the first that arrives in this terminal, else the first. */
export const hintKey = (
  chords: readonly string[],
  env: SytuiEnvironment = detectEnvironment(),
): string | undefined => chords.find((chord) => arrives(chord, env)) ?? chords[0];
