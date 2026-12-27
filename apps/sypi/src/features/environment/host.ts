import { detectEnvironment, useEnvironment, type SytuiEnvironment } from "@synthryn/sytui";

/** What the status line's host segment shows: the SSH host, then the multiplexer (tmux, zellij, herdr...). */
export function hostSegments(env: SytuiEnvironment, hostname: string, sshLabel: string): string[] {
  const parts: string[] = [];
  if (env.ssh.value) parts.push(sshLabel.replaceAll("{host}", hostname));
  if (env.mosh.value) parts.push("mosh");
  if (env.multiplexer.value !== null) parts.push(env.multiplexer.value);
  return parts;
}

/** Whether the machine drawing is not the one in front of the person, so a desktop notification would be lost. */
export const isRemote = (env: SytuiEnvironment): boolean => env.ssh.value || env.mosh.value;

/** The live environment; a tree mounted without a SyTUI app (unit tests) falls back to the process variables. */
export function useTerminalEnvironment(): SytuiEnvironment {
  try {
    return useEnvironment();
  } catch {
    return detectEnvironment();
  }
}

/** Whether the terminal reports enhanced keys (Kitty protocol), so chords like Ctrl+, arrive. */
export const useEnhancedKeys = (): boolean =>
  useTerminalEnvironment().keyboardProtocol.value === "kitty";

/** Terminals that open OSC 8 links. SyTUI keeps the same list but does not export its answer. */
const LINK_TERMINALS: readonly string[] = [
  "foot",
  "ghostty",
  "iterm",
  "kitty",
  "konsole",
  "wezterm",
  "windows-terminal",
];
/** The first tmux that passes links on, and the first VTE that opens them (`VTE_VERSION` 0.50). */
const TMUX_LINKS = [3, 4] as const;
const VTE_LINKS = 5000;

/**
 * Whether the person can open a link in the terminal itself. Not on the pixel route, where the text
 * is a picture. A wrong "no" only shows an address that was not needed.
 */
export function linksOpen(
  setting: boolean | "auto",
  env: SytuiEnvironment,
  pixels: boolean,
  variables: NodeJS.ProcessEnv = process.env,
): boolean {
  if (pixels) return false;
  if (setting !== "auto") return setting;
  const multiplexer = env.multiplexer.value;
  if (env.mosh.value || multiplexer === "screen") return false;
  if (multiplexer === "tmux") {
    const [, major, minor] =
      /(\d+)\.(\d+)/u.exec(variables["TERM_PROGRAM_VERSION"] ?? "")?.map(Number) ?? [];
    if (variables["TERM_PROGRAM"] !== "tmux" || major === undefined || minor === undefined)
      return false;
    if (major < TMUX_LINKS[0] || (major === TMUX_LINKS[0] && minor < TMUX_LINKS[1])) return false;
  }
  const terminal = env.terminal.value;
  return terminal === "vte"
    ? Number(variables["VTE_VERSION"] ?? "0") >= VTE_LINKS
    : LINK_TERMINALS.includes(terminal);
}
