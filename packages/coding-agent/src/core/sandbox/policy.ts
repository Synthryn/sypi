/**
 * SyPi sandbox policy. Decides what to do with one bash command without
 * any UI. `decideCommand` is pure over injected host facts; the hook layer only
 * renders the outcome and feeds back the human's answer.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../paths.ts";
import { analyzeWriteIntent, type WriteIntent } from "../write-intent.ts";
import type { SandboxConfig } from "./config.ts";
import { resolveWriteRoots, type SandboxRootErrorCode, type WritableRootOptions } from "./roots.ts";
import { isSandboxWrapped, wrapCommandWithRoots } from "./seatbelt.ts";
import type { SandboxSupport } from "./support.ts";

/** The `YOLO ` per-invocation bypass prefix. Mirrors rtk's `NORTK ` escape hatch. */
const YOLO_PREFIX = /^\s*YOLO\s+/;

/** Refusal code when enforce mode lacks a fully usable backend. */
export const SANDBOX_UNAVAILABLE = "SANDBOX_UNAVAILABLE";

/**
 * The limit that holds even where enforcement works, stated once: the boundary
 * covers what sypi launches, not sypi and not extension code running inside it.
 */
export const SANDBOX_SCOPE_NOTE =
  "the sandbox constrains processes sypi launches - it does not constrain sypi itself, " +
  "and it does not constrain extension code, which runs inside sypi";

export function isYolo(command: string): boolean {
  return YOLO_PREFIX.test(command);
}

export function stripYolo(command: string): string {
  return command.replace(YOLO_PREFIX, "");
}

export function logSandboxBypass(command: string): void {
  const path = join(stateDir("logs"), "sandbox-bypass.log");
  appendFileSync(path, `${new Date().toISOString()}\t${command.trim()}\n`);
}

/**
 * `pass`: nothing to do. `bypass`: run `command` unsandboxed and log it.
 * `observe`: shadow mode — report `intents`, never modify the command.
 * `escalate`: enforce mode wants a human answer before running. `wrap`: run
 * `command` (already seatbelt-wrapped) instead of what was asked. Failure
 * variants refuse to manufacture or claim a boundary that cannot be enforced.
 */
export type SandboxDecision =
  | { kind: "pass" }
  | { kind: "bypass"; command: string }
  | { kind: "observe"; intents: readonly WriteIntent[]; prompt: boolean }
  | { kind: "escalate"; intents: readonly WriteIntent[] }
  | { kind: "wrap"; command: string }
  | {
      kind: "unavailable";
      code: typeof SANDBOX_UNAVAILABLE;
      support: Exclude<SandboxSupport, { enforcement: "full" }>;
    }
  | { kind: "invalid-roots"; code: SandboxRootErrorCode; detail: string };

export interface SandboxDecisionInput {
  command: string;
  cwd: string;
  config: SandboxConfig;
  support?: SandboxSupport;
  rootOptions?: WritableRootOptions;
  /** No UI means no prompt: an unattended run is never gated. */
  hasUI: boolean;
}

/** Prompting needs a flagged command, an attached UI, and an approval axis that asks. */
function wantsPrompt(config: SandboxConfig, flagged: boolean, hasUI: boolean): boolean {
  return flagged && hasUI && (config.approval === "on-request" || config.approval === "untrusted");
}

export function decideCommand(input: SandboxDecisionInput): SandboxDecision {
  const { command, cwd, config, rootOptions, hasUI } = input;

  // YOLO applies in any mode.
  if (isYolo(command)) return { kind: "bypass", command: stripYolo(command) };
  const support: SandboxSupport = input.support ?? {
    enforcement: "unavailable",
    enforced: false,
    detail: "sandbox backend support was not established",
  };
  if (config.mode === "enforce" && support.enforcement !== "full") {
    return { kind: "unavailable", code: SANDBOX_UNAVAILABLE, support };
  }

  const rootResolution = resolveWriteRoots(cwd, config.trustedFolders, rootOptions);
  if (rootResolution.kind === "invalid") {
    return {
      kind: "invalid-roots",
      code: rootResolution.code,
      detail: rootResolution.detail,
    };
  }
  // Never double-wrap a command another pass already sandboxed (idempotent).
  if (isSandboxWrapped(command)) return { kind: "pass" };

  const roots = rootResolution.roots;
  const intents = analyzeWriteIntent(command, cwd, roots);
  const prompt = wantsPrompt(config, intents.length > 0, hasUI);

  // Observe-before-enforce: report, never block, never modify the command.
  if (config.mode === "shadow") return { kind: "observe", intents, prompt };
  if (prompt) return { kind: "escalate", intents };
  return { kind: "wrap", command: wrapCommandWithRoots(command, roots) };
}

/** The first few flagged targets, for a one-line human summary. */
export function targetList(intents: readonly WriteIntent[]): string {
  return intents
    .slice(0, 3)
    .map((intent) => intent.target)
    .join(", ");
}
