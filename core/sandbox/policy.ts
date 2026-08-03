/**
 * sypi-core/sandbox/policy — what to do with one bash command, decided without
 * any UI. `decideCommand` is pure; the hook layer only renders the outcome and
 * feeds back the human's answer. `sandboxSupport` is the single place the
 * per-platform coverage claim is stated, so no surface can widen it by accident.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeWriteIntent, type WriteIntent } from "@synthryn/sypi-coding-agent/extension-api";
import { stateDir } from "../../packages/coding-agent/src/core/paths.ts";
import type { SandboxConfig } from "./config.ts";
import { defaultWriteRoots, isSandboxWrapped, wrapWithSandbox } from "./seatbelt.ts";

/** The `YOLO ` per-invocation bypass prefix — mirrors rtk's `NORTK ` escape hatch. */
const YOLO_PREFIX = /^\s*YOLO\s+/;

/**
 * Whether a kernel-enforced filesystem boundary exists on a platform, and the
 * one sentence describing it. `enforced: false` means there is NO boundary —
 * never a no-op that reports itself as coverage.
 */
export interface SandboxSupport {
  enforced: boolean;
  detail: string;
}

/**
 * macOS is the only platform with a boundary today. `sandbox-exec` has been
 * deprecated by Apple since 10.10 — it works and is widely relied on, but the
 * deprecation is stated rather than depended on silently.
 */
export function sandboxSupport(platform: NodeJS.Platform): SandboxSupport {
  if (platform === "darwin") {
    return {
      enforced: true,
      detail:
        "macOS seatbelt (`sandbox-exec`) — kernel-enforced for bash commands sypi launches. " +
        "Apple has deprecated `sandbox-exec` since 10.10; it works today and could be removed.",
    };
  }
  if (platform === "linux") {
    return {
      enforced: false,
      detail:
        "no filesystem sandbox on Linux — bubblewrap and Landlock are not wired up, " +
        "so nothing is enforced here.",
    };
  }
  if (platform === "win32") {
    return { enforced: false, detail: "no filesystem sandbox on Windows — nothing is enforced." };
  }
  return { enforced: false, detail: `no filesystem sandbox on ${platform} — nothing is enforced.` };
}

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
 * `command` (already seatbelt-wrapped) instead of what was asked.
 */
export type SandboxDecision =
  | { kind: "pass" }
  | { kind: "bypass"; command: string }
  | { kind: "observe"; intents: readonly WriteIntent[]; prompt: boolean }
  | { kind: "escalate"; intents: readonly WriteIntent[] }
  | { kind: "wrap"; command: string };

export interface SandboxDecisionInput {
  command: string;
  cwd: string;
  config: SandboxConfig;
  /** No UI means no prompt: an unattended run is never gated. */
  hasUI: boolean;
}

/** Prompting needs a flagged command, an attached UI, and an approval axis that asks. */
function wantsPrompt(config: SandboxConfig, flagged: boolean, hasUI: boolean): boolean {
  return flagged && hasUI && (config.approval === "on-request" || config.approval === "untrusted");
}

export function decideCommand(input: SandboxDecisionInput): SandboxDecision {
  const { command, cwd, config, hasUI } = input;

  // YOLO applies in any mode.
  if (isYolo(command)) return { kind: "bypass", command: stripYolo(command) };
  // Never double-wrap a command another pass already sandboxed (idempotent).
  if (isSandboxWrapped(command)) return { kind: "pass" };

  const roots = defaultWriteRoots(cwd, config.trustedFolders);
  const intents = analyzeWriteIntent(command, cwd, roots);
  const prompt = wantsPrompt(config, intents.length > 0, hasUI);

  // Observe-before-enforce: report, never block, never modify the command.
  if (config.mode === "shadow") return { kind: "observe", intents, prompt };
  if (prompt) return { kind: "escalate", intents };
  return { kind: "wrap", command: wrapWithSandbox(command, cwd, config.trustedFolders) };
}

/** The first few flagged targets, for a one-line human summary. */
export function targetList(intents: readonly WriteIntent[]): string {
  return intents
    .slice(0, 3)
    .map((intent) => intent.target)
    .join(", ");
}
