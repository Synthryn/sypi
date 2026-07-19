/**
 * jardopi-rtk — forced token-killer proxy (L5).
 *
 * Every bash command is rewritten through `rtk` via `core/rtk.wrapBash`.
 * The explicit `NORTK ` prefix is the escape hatch: the command runs raw and
 * the bypass is appended to `jardopi/logs/rtk-bypass.log`. Covers both agent
 * bash tool calls (`tool_call`, mutated in place) and manual `!`/`!!`
 * commands (`user_bash`, wrapped via custom BashOperations).
 *
 * rtk is installed per machine, not chezmoi-synced, so a synced-but-
 * unprovisioned box has no rtk. The binary is probed once and cached; when it
 * is absent, commands run raw (unproxied) and a one-time notice is shown,
 * rather than every bash call being rewritten to a missing binary and failing
 * (T-204).
 */
import { accessSync, constants } from "node:fs";
import { basename, delimiter, join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  UserBashEventResult,
} from "@earendil-works/pi-coding-agent";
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

/** Just the notify surface the fallback notice needs (a full ctx satisfies it). */
type Notifier = Pick<ExtensionContext, "ui">;

/** Escape a user-supplied bypass keyword for safe use inside a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `path` exists and is executable. */
function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when `binary` resolves to an executable: a path with a directory
 * component is checked directly, a bare name is searched across PATH. A pure
 * filesystem probe — no subprocess — so it is safe to run synchronously.
 */
function binaryExists(binary: string): boolean {
  if (binary === "") return false;
  if (basename(binary) !== binary) return isExecutable(binary);
  const dirs = (process.env["PATH"] ?? "").split(delimiter);
  return dirs.some((dir) => dir !== "" && isExecutable(join(dir, binary)));
}

/**
 * The presence probe, cache, and one-time-notice state. `probe` is the seam a
 * test overrides so availability is deterministic without touching PATH; the
 * cache re-probes only when the configured binary name changes.
 */
let probe: (binary: string) => boolean = binaryExists;
let cachedBinary: string | undefined;
let cachedAvailable = false;
let notifiedMissing = false;

/** Cached rtk-presence check; re-probes only when `binary` changes. */
function rtkAvailable(binary: string): boolean {
  if (binary !== cachedBinary) {
    cachedBinary = binary;
    cachedAvailable = probe(binary);
  }
  return cachedAvailable;
}

/**
 * Reset the probe cache and the one-time missing-notice flag; an optional probe
 * override makes the availability check deterministic in tests (the default
 * scans PATH).
 */
export function resetRtkProbe(override?: (binary: string) => boolean): void {
  probe = override ?? binaryExists;
  cachedBinary = undefined;
  cachedAvailable = false;
  notifiedMissing = false;
}

/** Warn once per session that rtk is absent and commands run unproxied. */
function notifyMissing(binary: string, ctx: Notifier | undefined): void {
  if (notifiedMissing || ctx === undefined) return;
  notifiedMissing = true;
  ctx.ui.notify(
    `rtk not found (${binary}) — bash commands run unproxied; install rtk to restore token savings`,
    "warning",
  );
}

interface ResolvedRtk {
  binary: string;
  prefix: RegExp;
}

/** Resolve the active profile's rtk binary and bypass prefix (code defaults otherwise). */
function resolveRtk(): ResolvedRtk {
  const rtk = readProfile(activeProfile())?.rtk;
  const prefix =
    rtk?.bypassPrefix !== undefined
      ? new RegExp(`^\\s*${escapeRegExp(rtk.bypassPrefix)}\\s+`)
      : BYPASS_PREFIX;
  const binary = rtk?.binary ?? "rtk";
  return { binary, prefix };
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
 * prefix is logged and stripped to run raw; everything else is wrapped through
 * the (possibly profile-overridden) rtk binary. When rtk is not installed, the
 * command runs raw (unwrapped) and `ctx` — when given — gets a one-time notice.
 */
export function transformCommand(command: string, ctx?: Notifier): string {
  const { binary, prefix } = resolveRtk();
  if (isBypass(command, prefix)) {
    logBypass(command);
    return stripBypass(command, prefix);
  }
  if (!rtkAvailable(binary)) {
    notifyMissing(binary, ctx);
    return command;
  }
  return wrapThroughRtk(command, binary, prefix);
}

/** jardopi-rtk extension factory: hooks only, no tool, no commands. */
export default function jardopiRtk(pi: ExtensionAPI): void {
  // Probe rtk once at load and cache it: on a synced-but-unprovisioned machine
  // rtk is absent, so this decides up front whether commands proxy or run raw
  // instead of rewriting every bash call to a missing binary (T-204).
  rtkAvailable(resolveRtk().binary);

  pi.on("tool_call", (event, ctx): undefined => {
    if (event.toolName !== "bash") return undefined;
    const input: unknown = event.input;
    if (typeof input !== "object" || input === null) return undefined;
    const record = input as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string") return undefined;
    record["command"] = transformCommand(command, ctx);
    return undefined;
  });

  const local = createLocalBashOperations();
  pi.on(
    "user_bash",
    (_event, ctx): UserBashEventResult => ({
      operations: {
        exec: (command, cwd, options) => local.exec(transformCommand(command, ctx), cwd, options),
      },
    }),
  );
}
