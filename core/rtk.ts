/**
 * jardopi-core/rtk — helpers for the forced rtk proxy (L5).
 *
 * `wrapBash` rewrites a bash command through `rtk`; `NORTK ` prefix is the
 * explicit, logged escape hatch. Commands with shell-control operators are
 * left raw (rtk proxies single commands, not shell pipelines).
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { jardopiHome } from "./paths.ts";

/** Default bypass prefix (code-default fallback; a profile may override it). */
export const BYPASS_PREFIX = /^\s*NORTK\s+/;
const SHELL_CONTROL = /[|&;<>`]|\$\(|^\s*(?:cd|source|\.|export|for|while|if)\s/;

/** True when the command carries the (possibly custom) bypass prefix. */
export function isBypass(command: string, prefix: RegExp = BYPASS_PREFIX): boolean {
  return prefix.test(command);
}

/** Remove the bypass prefix, returning the raw command. */
export function stripBypass(command: string, prefix: RegExp = BYPASS_PREFIX): string {
  return command.replace(prefix, "");
}

/**
 * Rewrite a command through the rtk proxy binary. Returns the command
 * unchanged when it is already rtk-proxied, carries the bypass prefix, or is
 * a compound shell construct rtk cannot proxy.
 */
export function wrapBash(command: string, binary: string = "rtk"): string {
  const trimmed = command.trim();
  if (trimmed === "") return command;
  if (isBypass(command)) return command;
  if (trimmed === binary || trimmed.startsWith(`${binary} `)) return command;
  if (SHELL_CONTROL.test(trimmed)) return command;
  return `${binary} ${trimmed}`;
}

/** Append a bypass to the persistent log (`jardopi/logs/rtk-bypass.log`). */
export function logBypass(command: string): void {
  const dir = join(jardopiHome(), "logs");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "rtk-bypass.log"), `${new Date().toISOString()}\t${command.trim()}\n`);
}
