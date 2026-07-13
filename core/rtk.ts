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

const BYPASS_PREFIX = /^\s*NORTK\s+/;
const SHELL_CONTROL = /[|&;<>`]|\$\(|^\s*(?:cd|source|\.|export|for|while|if)\s/;

/** True when the command carries the explicit `NORTK ` bypass prefix. */
export function isBypass(command: string): boolean {
  return BYPASS_PREFIX.test(command);
}

/** Remove the `NORTK ` prefix, returning the raw command. */
export function stripBypass(command: string): string {
  return command.replace(BYPASS_PREFIX, "");
}

/**
 * Rewrite a command through rtk. Returns the command unchanged when it is
 * already rtk-proxied, carries the bypass prefix, or is a compound shell
 * construct rtk cannot proxy.
 */
export function wrapBash(command: string): string {
  const trimmed = command.trim();
  if (trimmed === "") return command;
  if (isBypass(command)) return command;
  if (trimmed === "rtk" || trimmed.startsWith("rtk ")) return command;
  if (SHELL_CONTROL.test(trimmed)) return command;
  return `rtk ${trimmed}`;
}

/** Append a bypass to the persistent log (`jardopi/logs/rtk-bypass.log`). */
export function logBypass(command: string): void {
  const dir = join(jardopiHome(), "logs");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "rtk-bypass.log"), `${new Date().toISOString()}\t${command.trim()}\n`);
}
