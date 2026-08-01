/**
 * sypi-rtk — forced token-killer proxy.
 *
 * Every bash command is rewritten through `rtk` via `core/rtk.wrapBash`.
 * The explicit `NORTK ` prefix is the escape hatch: the command runs raw and
 * the bypass is appended to `sypi/logs/rtk-bypass.log`. Covers both agent
 * bash tool calls (`tool_call`, mutated in place) and manual `!`/`!!`
 * commands (`user_bash`, wrapped via custom BashOperations).
 *
 * rtk is installed per machine, not chezmoi-synced, so a synced-but-
 * unprovisioned box has no rtk. The binary is probed once and cached; when it
 * is absent, commands run raw (unproxied) and a one-time notice is shown,
 * rather than every bash call being rewritten to a missing binary and failing.
 * The probe is the fast path, but it only runs once: if rtk is deleted mid-
 * session, `execWithRtkFallback` catches the wrapped command's "command not
 * found" at exec time, flips the cache to absent, and re-execs raw.
 */
import { accessSync, constants } from "node:fs";
import { basename, delimiter, join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  UserBashEventResult,
} from "@synthryn/sypi-coding-agent";
import { createLocalBashOperations } from "@synthryn/sypi-coding-agent";
import { resolveProfile } from "../../core/profile.ts";
import { BYPASS_PREFIX, isBypass, logBypass, stripBypass, wrapBash } from "../../core/rtk.ts";

/** Just the notify surface the fallback notice needs (a full ctx satisfies it). */
type Notifier = Pick<ExtensionContext, "ui">;
type TrustedNotifier = Pick<ExtensionContext, "ui" | "isProjectTrusted">;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

function rtkAvailable(binary: string): boolean {
  if (binary !== cachedBinary) {
    cachedBinary = binary;
    cachedAvailable = probe(binary);
  }
  return cachedAvailable;
}

/**
 * Force the probe cache to "rtk absent" without re-probing, for when a
 * wrapped command fails at exec time because rtk was deleted after the
 * init probe — every later command then runs raw for the rest of the session.
 */
function markRtkMissing(binary: string): void {
  cachedBinary = binary;
  cachedAvailable = false;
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

function resolveRtk(cwd?: string, projectTrusted = false): ResolvedRtk {
  const rtk = resolveProfile(cwd, projectTrusted)?.rtk;
  const prefix =
    rtk?.bypassPrefix !== undefined
      ? new RegExp(`^\\s*${escapeRegExp(rtk.bypassPrefix)}\\s+`)
      : BYPASS_PREFIX;
  const binary = rtk?.binary ?? "rtk";
  return { binary, prefix };
}

/**
 * Wrap a command through rtk, honoring a profile's custom bypass prefix.
 * `wrapBash` still hardcodes the built-in `NORTK ` bypass, so once a profile
 * overrides the prefix, a stale `NORTK `-only match needs re-deciding from the de-prefixed command.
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
 * Transform one command: a bypass prefix is logged and stripped to run raw;
 * everything else wraps through rtk. If rtk is not installed, the command
 * runs raw and `ctx` gets a one-time notice.
 */
export function transformCommand(
  command: string,
  ctx?: Notifier,
  cwd?: string,
  projectTrusted = false,
): string {
  const { binary, prefix } = resolveRtk(cwd, projectTrusted);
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

type BashOps = ReturnType<typeof createLocalBashOperations>;
type ExecOptions = Parameters<BashOps["exec"]>[2];
type ExecOutcome = Awaited<ReturnType<BashOps["exec"]>>;

/** Shell exit status for "command not found". */
const CMD_NOT_FOUND = 127;
/** Cap on the leading output scanned for a missing-binary signal. */
const CAPTURE_LIMIT = 4096;

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

/**
 * True when `output` is a shell "command not found" naming `binary`.
 * Anchored to `binary` as the subject so an inner command rtk itself
 * fails to find isn't mistaken for rtk being gone.
 */
function isMissingBinaryOutput(output: string, binary: string): boolean {
  const b = escapeRegExp(binary);
  // bash / sh / dash: "bash: rtk: command not found", "sh: 1: rtk: not found".
  if (new RegExp(`(?:^|[\\s:])${b}: (?:command )?not found`, "m").test(output)) return true;
  // zsh: "zsh: command not found: rtk".
  if (new RegExp(`command not found: ${b}(?![\\w-])`, "m").test(output)) return true;
  return false;
}

/**
 * Execute one user_bash command through rtk with a mid-session fallback:
 * if rtk was deleted after the init probe, catch the resulting "command
 * not found", flip the cache to absent, warn once, and re-exec raw.
 */
export async function execWithRtkFallback(
  local: BashOps,
  command: string,
  cwd: string,
  options: ExecOptions,
  ctx?: TrustedNotifier,
): Promise<ExecOutcome> {
  const projectTrusted = ctx?.isProjectTrusted() ?? false;
  const { binary } = resolveRtk(cwd, projectTrusted);
  const wrapped = transformCommand(command, ctx, cwd, projectTrusted);
  if (wrapped !== `${binary} ${command.trim()}`) {
    // Not rtk-wrapped by us — nothing to fall back from.
    return local.exec(wrapped, cwd, options);
  }

  const fallback = (): Promise<ExecOutcome> => {
    markRtkMissing(binary);
    notifyMissing(binary, ctx);
    return local.exec(command, cwd, options);
  };

  // Tee output so the missing-binary signal can be inspected while still
  // streaming live to the caller (buffering it would stall long commands).
  let captured = "";
  const tee: ExecOptions = {
    ...options,
    onData: (data: Buffer): void => {
      if (captured.length < CAPTURE_LIMIT) captured += data.toString("utf8");
      options.onData(data);
    },
  };

  let result: ExecOutcome;
  try {
    result = await local.exec(wrapped, cwd, tee);
  } catch (err) {
    if (isEnoent(err)) return fallback();
    throw err;
  }
  if (result.exitCode === CMD_NOT_FOUND && isMissingBinaryOutput(captured, binary)) {
    return fallback();
  }
  return result;
}

/** sypi-rtk extension factory: hooks only, no tool, no commands. */
export default function sypiRtk(pi: ExtensionAPI): void {
  // Probe rtk once at load and cache it: on a synced-but-unprovisioned machine
  // rtk is absent, so this decides up front whether commands proxy or run raw
  // instead of rewriting every bash call to a missing binary.
  rtkAvailable(resolveRtk().binary);

  pi.on("tool_call", (event, ctx): undefined => {
    if (event.toolName !== "bash") return undefined;
    const input: unknown = event.input;
    if (typeof input !== "object" || input === null) return undefined;
    const record = input as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string") return undefined;
    record["command"] = transformCommand(command, ctx, ctx.cwd, ctx.isProjectTrusted());
    return undefined;
  });

  const local = createLocalBashOperations();
  pi.on(
    "user_bash",
    (_event, ctx): UserBashEventResult => ({
      operations: {
        exec: (command, cwd, options) => execWithRtkFallback(local, command, cwd, options, ctx),
      },
    }),
  );
}
