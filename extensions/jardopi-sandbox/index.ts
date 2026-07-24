/**
 * jardopi-sandbox — opt-in macOS filesystem sandbox (seatbelt), observe-first.
 *
 * A `tool_call` hook over bash that, per the profile's `sandbox` field, either
 * OBSERVES writes escaping the workspace boundary (`shadow`, report-only) or
 * ENFORCES it with the kernel via `sandbox-exec` (`enforce`), by mutating
 * `event.input.command` in place. macOS only — Windows/Linux get a no-op.
 *
 * `YOLO ` prefix runs that one command unsandboxed: re-typed per invocation,
 * never persisted, always appended to a bypass log.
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

/** The session entry other extensions (e.g. the statusline) can read. */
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

function targetList(intents: readonly WriteIntent[]): string {
  return intents
    .slice(0, 3)
    .map((intent) => intent.target)
    .join(", ");
}

function wantsPrompt(config: SandboxConfig, flagged: boolean, hasUI: boolean): boolean {
  return flagged && hasUI && (config.approval === "on-request" || config.approval === "untrusted");
}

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
  if (platform !== "darwin") return;

  // One-time notice for a malformed `sandbox` field falling back to shadow.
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
    // Malformed config fails CLOSED to shadow — warn once, then run the shadow path below.
    if (resolution.kind === "invalid" && !notifiedInvalid) {
      notifiedInvalid = true;
      c.ui.notify(
        "jardopi-sandbox: the profile's `sandbox` field is malformed — falling back to SHADOW mode" +
          " (observe + report, not blocking). Fix mode/approval/trustedFolders to restore your intended sandbox.",
        "warning",
      );
    }
    const config = resolution.config;

    // YOLO applies in any mode.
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

    // enforce: escalate to run-outside-once or block; otherwise wrap silently.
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

function shadowBlockReason(intents: readonly WriteIntent[]): string {
  return (
    `Blocked by the user: this command writes outside the sandbox workspace boundary (${targetList(intents)}).` +
    " The user chose to deny it. Do not retry or rephrase — if the write is intended, ask the user."
  );
}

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
