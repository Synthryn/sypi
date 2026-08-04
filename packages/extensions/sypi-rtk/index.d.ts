import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import { type BashOperations } from "./local-bash.js";
/** The ctx surface the rtk transform reads: notify + host-resolved settings. */
export type RtkContext = Pick<ExtensionContext, "ui" | "readScopedSettings">;
/**
 * Reset the probe cache and the one-time missing-notice flag; an optional probe
 * override makes the availability check deterministic in tests (the default
 * scans PATH).
 */
export declare function resetRtkProbe(override?: (binary: string) => boolean): void;
/**
 * Transform one command: a bypass prefix is logged and stripped to run raw;
 * everything else wraps through rtk. If rtk is not installed, the command
 * runs raw and `ctx` gets a one-time notice.
 */
export declare function transformCommand(command: string, ctx?: RtkContext): string;
/** Shell exec options and outcome shapes, for wrappers delegating to BashOperations. */
export type ExecOptions = Parameters<BashOperations["exec"]>[2];
export type ExecOutcome = Awaited<ReturnType<BashOperations["exec"]>>;
/**
 * Execute one user_bash command through rtk with a mid-session fallback:
 * if rtk was deleted after the init probe, catch the resulting "command
 * not found", flip the cache to absent, warn once, and re-exec raw.
 */
export declare function execWithRtkFallback(
  local: BashOperations,
  command: string,
  cwd: string,
  options: ExecOptions,
  ctx?: RtkContext,
): Promise<ExecOutcome>;
/** sypi-rtk extension factory: hooks only, no tool, no commands. */
export default function sypiRtk(pi: ExtensionAPI): void;
