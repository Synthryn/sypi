/**
 * jardopi-rtk — forced token-killer proxy (L5).
 *
 * Every bash command is rewritten through `rtk` via `core/rtk.wrapBash`.
 * The explicit `NORTK ` prefix is the escape hatch: the command runs raw and
 * the bypass is appended to `jardopi/logs/rtk-bypass.log`. Covers both agent
 * bash tool calls (`tool_call`, mutated in place) and manual `!`/`!!`
 * commands (`user_bash`, wrapped via custom BashOperations).
 */
import type { ExtensionAPI, UserBashEventResult } from "@earendil-works/pi-coding-agent";
import { createLocalBashOperations } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  BYPASS_PREFIX,
  isBypass,
  logBypass,
  readProfile,
  stripBypass,
  wrapBash,
} from "../../core/index.ts";

/** Escape a user-supplied bypass keyword for safe use inside a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wrap a command through rtk, honoring a profile's custom bypass prefix.
 *
 * `wrapBash` still hardcodes the built-in `NORTK ` bypass in its own
 * short-circuit, so once a profile sets a different prefix, a command that
 * merely starts with the stale `NORTK ` word is no longer an escape hatch and
 * would be run raw (and unlogged) instead of proxied. When only that stale
 * check would fire, re-decide from the de-prefixed command (so pipelines still
 * stay raw) and wrap the original.
 */
function wrapThroughRtk(command: string, binary: string, prefix: RegExp): string {
  const wrapped = wrapBash(command, binary);
  const staleBypassOnly =
    wrapped === command && isBypass(command, BYPASS_PREFIX) && !isBypass(command, prefix);
  if (!staleBypassOnly) return wrapped;
  const bare = stripBypass(command, BYPASS_PREFIX);
  return wrapBash(bare, binary) === bare ? command : `${binary} ${command.trim()}`;
}

/**
 * The L5 transform for one command: the (possibly profile-overridden) bypass
 * prefix is logged and stripped to run raw; everything else is wrapped
 * through the (possibly profile-overridden) rtk binary.
 */
export function transformCommand(command: string): string {
  const rtk = readProfile(activeProfile())?.rtk;
  const prefix =
    rtk?.bypassPrefix !== undefined
      ? new RegExp(`^\\s*${escapeRegExp(rtk.bypassPrefix)}\\s+`)
      : BYPASS_PREFIX;
  const binary = rtk?.binary ?? "rtk";
  if (isBypass(command, prefix)) {
    logBypass(command);
    return stripBypass(command, prefix);
  }
  return wrapThroughRtk(command, binary, prefix);
}

/** jardopi-rtk extension factory: hooks only, no tool, no commands. */
export default function jardopiRtk(pi: ExtensionAPI): void {
  pi.on("tool_call", (event): undefined => {
    if (event.toolName !== "bash") return undefined;
    const input: unknown = event.input;
    if (typeof input !== "object" || input === null) return undefined;
    const record = input as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string") return undefined;
    record["command"] = transformCommand(command);
    return undefined;
  });

  const local = createLocalBashOperations();
  pi.on(
    "user_bash",
    (): UserBashEventResult => ({
      operations: {
        exec: (command, cwd, options) => local.exec(transformCommand(command), cwd, options),
      },
    }),
  );
}
