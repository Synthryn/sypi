/** Helpers for routing simple shell commands through the configured rtk binary. */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";

/** Default bypass prefix. A profile may replace it at the extension boundary. */
export const BYPASS_PREFIX = /^\s*NORTK\s+/;
const SHELL_CONTROL = /[|&;<>`]|\$\(|^\s*(?:cd|source|\.|export|for|while|if)\s/;

export function isBypass(command: string, prefix: RegExp = BYPASS_PREFIX): boolean {
  return prefix.test(command);
}

export function stripBypass(command: string, prefix: RegExp = BYPASS_PREFIX): string {
  return command.replace(prefix, "");
}

/**
 * Prefix a simple command with rtk. Commands already routed through the selected
 * binary, explicit bypasses, and shell control expressions remain unchanged.
 */
export function wrapBash(command: string, binary: string = "rtk"): string {
  const trimmed = command.trim();
  if (trimmed === "") return command;
  if (isBypass(command)) return command;
  if (trimmed === binary || trimmed.startsWith(`${binary} `)) return command;
  if (SHELL_CONTROL.test(trimmed)) return command;
  return `${binary} ${trimmed}`;
}

export function logBypass(command: string): void {
  const directory = join(getAgentDir(), "logs");
  mkdirSync(directory, { recursive: true });
  appendFileSync(
    join(directory, "rtk-bypass.log"),
    `${new Date().toISOString()}\t${command.trim()}\n`,
  );
}
