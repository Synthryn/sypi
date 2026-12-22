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
