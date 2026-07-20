/**
 * jardopi-sandbox — opt-in macOS filesystem sandbox (seatbelt), observe-first.
 *
 * A `tool_call` hook over bash that, per the active profile's two-axis `sandbox`
 * field, either OBSERVES writes that escape the workspace boundary (`shadow`,
 * report-only, the low-friction on-ramp) or ENFORCES the boundary with the
 * kernel by wrapping the command in `sandbox-exec` (`enforce`). It rewrites the
 * bash command in place through the same tool_call seam jardopi-rtk uses to
 * proxy commands (mutate `event.input.command`, return undefined) — the only
 * mechanism Pi exposes that can change what bash runs.
 *
 * Design laws honored:
 *   - macOS ONLY: on Windows/Linux the extension registers nothing and is a
 *     complete no-op (hard constraint — never break those machines).
 *   - Opt-in: with no `sandbox` field the extension is inert. When opted in,
 *     `mode` defaults to `shadow` and `approval` to `never`, so a long unattended
 *     run is never gated by a prompt (observe-before-enforce, overnight-safe).
 *   - L1: imports only jardopi-core. L2: no model-facing tool, no new command —
 *     a hook plus a profile field. L3: state (the bypass log) lives under ~/.pi.
 *   - Deterministic, zero-LLM: the shadow scan is a bounded static analysis; the
 *     enforce wrap is a pure string transform. Neither slows bash.
 *
 * YOLO/bypass: a `YOLO ` command prefix runs that ONE command unsandboxed. It is
 * re-typed per invocation, never persisted as a setting, and appended to a
 * bypass log — extending /fuckit's accountability (a bypass is always recorded).
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { stateDir } from "../../core/index.ts";
import { readSandboxConfig, type SandboxConfig, type SandboxMode } from "./config.ts";
import { analyzeWriteIntent, type WriteIntent } from "./analyze.ts";
import { defaultWriteRoots, isSandboxWrapped, wrapWithSandbox } from "./seatbelt.ts";

/** Options for {@link registerSandbox}; `platform` is the test seam for the OS gate. */
export interface SandboxOptions {
  platform?: NodeJS.Platform;
}

/** The `YOLO ` per-invocation bypass prefix — mirrors rtk's `NORTK ` escape hatch. */
const YOLO_PREFIX = /^\s*YOLO\s+/;

/** The session entry other extensions (e.g. the statusline) can read — L1 forbids importing this ext. */
const SANDBOX_ENTRY = "jardopi.sandbox";

interface SandboxEntry {
  mode: SandboxMode;
  outOfBounds: string[];
}

/** Just the ctx surface this extension touches. */
interface SandboxCtx {
  cwd: string;
  hasUI: boolean;
  ui: {
    select: (title: string, options: readonly string[]) => Promise<string | undefined>;
    notify: (message: string, level?: "info" | "warning" | "error") => void;
  };
}

/** True when the command carries the `YOLO ` bypass prefix. */
export function isYolo(command: string): boolean {
  return YOLO_PREFIX.test(command);
}

/** Strip the `YOLO ` prefix, returning the raw command to run unsandboxed. */
export function stripYolo(command: string): string {
  return command.replace(YOLO_PREFIX, "");
}

/** Append a bypass to the persistent log (`jardopi/logs/sandbox-bypass.log`). */
export function logSandboxBypass(command: string): void {
  const path = join(stateDir("logs"), "sandbox-bypass.log");
  appendFileSync(path, `${new Date().toISOString()}\t${command.trim()}\n`);
}

/** A short list of flagged targets for a message (capped). */
function targetList(intents: readonly WriteIntent[]): string {
  return intents
    .slice(0, 3)
    .map((intent) => intent.target)
    .join(", ");
}

/** Whether an out-of-bounds command should escalate to a human prompt. */
function wantsPrompt(config: SandboxConfig, flagged: boolean, hasUI: boolean): boolean {
  return flagged && hasUI && (config.approval === "on-request" || config.approval === "untrusted");
}

/** Report (report-only) that a command wants to write outside the boundary. */
function reportShadow(pi: ExtensionAPI, c: SandboxCtx, intents: readonly WriteIntent[]): void {
  pi.appendEntry(SANDBOX_ENTRY, {
    mode: "shadow",
    outOfBounds: intents.map((intent) => intent.target),
  } satisfies SandboxEntry);
  c.ui.notify(
    `jardopi-sandbox (shadow): this command wants to write outside the workspace boundary` +
      ` (${targetList(intents)}). Report only — not blocked. Set sandbox.mode "enforce" to deny it.`,
    "info",
  );
}

export function registerSandbox(pi: ExtensionAPI, options?: SandboxOptions): void {
  const platform = options?.platform ?? process.platform;
  // Non-macOS: register NOTHING. seatbelt is macOS-only; Windows/Linux stay a
  // complete no-op so those machines are never touched (hard constraint).
  if (platform !== "darwin") return;

  // One-time notice that a malformed `sandbox` profile field failed CLOSED to
  // shadow (never silently — the user may believe a stricter control is armed).
  let notifiedInvalid = false;

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return undefined;
    const input: unknown = event.input;
    if (typeof input !== "object" || input === null) return undefined;
    const record = input as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string") return undefined;

    const c = ctx as unknown as SandboxCtx;
    const resolution = readSandboxConfig(c.cwd);
    if (resolution.kind === "off") return undefined;
    // Malformed config fails CLOSED to shadow (observe + report, never block)
    // rather than disabling the sandbox — warn once, then run the shadow path
    // below with the safe fallback config the resolution carries.
    if (resolution.kind === "invalid" && !notifiedInvalid) {
      notifiedInvalid = true;
      c.ui.notify(
        "jardopi-sandbox: the profile's `sandbox` field is malformed — falling back to SHADOW mode" +
          " (observe + report, not blocking). Fix mode/approval/trustedFolders to restore your intended sandbox.",
        "warning",
      );
    }
    const config = resolution.config;

    // YOLO: run this ONE command unsandboxed. Re-typed per invocation, never a
    // persisted setting, always logged (accountability). Applies in any mode.
    if (isYolo(command)) {
      const bare = stripYolo(command);
      logSandboxBypass(bare);
      c.ui.notify(
        "jardopi-sandbox: YOLO bypass — this command runs UNSANDBOXED (logged, this invocation only).",
        "warning",
      );
      record["command"] = bare;
      return undefined;
    }

    // Never double-wrap a command another pass already sandboxed (idempotent).
    if (isSandboxWrapped(command)) return undefined;

    const roots = defaultWriteRoots(c.cwd, config.trustedFolders);
    const intents = analyzeWriteIntent(command, c.cwd, roots);
    const flagged = intents.length > 0;
    const prompt = wantsPrompt(config, flagged, c.hasUI);

    if (config.mode === "shadow") {
      // Observe-before-enforce: report, never block, never modify the command.
      if (flagged) reportShadow(pi, c, intents);
      if (prompt) {
        const choice = await c.ui.select(
          `Sandbox (shadow): allow write outside boundary (${targetList(intents)})?`,
          ["allow once", "block once"],
        );
        if (choice === "block once") {
          return { block: true, reason: shadowBlockReason(intents) };
        }
      }
      return undefined;
    }

    // enforce: kernel deny-default. When a flagged command may escalate to a
    // human (approval asks + UI), offer to run it outside the sandbox once
    // (logged) or block; otherwise wrap it silently — the kernel enforces.
    if (prompt) {
      const choice = await c.ui.select(
        `Sandbox (enforce): command writes outside boundary (${targetList(intents)}).`,
        ["run outside sandbox once", "block"],
      );
      if (choice === "run outside sandbox once") {
        logSandboxBypass(command);
        c.ui.notify(
          "jardopi-sandbox: escalated — this command runs UNSANDBOXED once (logged).",
          "warning",
        );
        return undefined;
      }
      return { block: true, reason: enforceBlockReason(intents) };
    }
    record["command"] = wrapWithSandbox(command, c.cwd, config.trustedFolders);
    return undefined;
  });
}

/** Model-facing text for a shadow-mode human block. */
function shadowBlockReason(intents: readonly WriteIntent[]): string {
  return (
    `Blocked by the user: this command writes outside the sandbox workspace boundary (${targetList(intents)}).` +
    " The user chose to deny it. Do not retry or rephrase — if the write is intended, ask the user."
  );
}

/** Model-facing text for an enforce-mode human block. */
function enforceBlockReason(intents: readonly WriteIntent[]): string {
  return (
    `Blocked by jardopi-sandbox (enforce): this command writes outside the sandbox workspace boundary` +
    ` (${targetList(intents)}), and the user declined to run it unsandboxed. This is a deliberate` +
    " filesystem boundary, not an error — do not retry or route around it. Ask the user if the write is intended."
  );
}

export default function jardopiSandbox(pi: ExtensionAPI): void {
  registerSandbox(pi);
}
