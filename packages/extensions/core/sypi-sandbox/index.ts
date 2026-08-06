/**
 * sypi-sandbox — the hook half of the core sandbox subsystem.
 *
 * A `tool_call` hook over bash that hands each command to `core/sandbox` and
 * renders the decision it gets back: report it (shadow), wrap it so the kernel
 * enforces the boundary (enforce), ask the human, or let it through. All the
 * policy lives in core; this file owns only what an extension can do — reading
 * the event, mutating `event.input.command`, and talking to the user.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import {
  decideCommand,
  logSandboxBypass,
  readSandboxConfig,
  sandboxSupport,
  type SandboxMode,
  targetList,
  type WriteIntent,
} from "@synthryn/sypi-coding-agent/extension-api";

/** Options for {@link registerSandbox}; `platform` is the test seam for the OS gate. */
export interface SandboxOptions {
  platform?: NodeJS.Platform;
}

/** The session entry other extensions (e.g. the statusline) can read. */
const SANDBOX_ENTRY = "sypi.sandbox";

/** Just the ctx surface this extension touches. */
interface SandboxCtx {
  cwd: string;
  hasUI: boolean;
  isProjectTrusted: () => boolean;
  ui: {
    select: (title: string, options: readonly string[]) => Promise<string | undefined>;
    notify: (message: string, level?: "info" | "warning" | "error") => void;
  };
}

interface SandboxEntry {
  mode: SandboxMode;
  outOfBounds: string[];
}

function reportShadow(api: ExtensionAPI, c: SandboxCtx, intents: readonly WriteIntent[]): void {
  api.appendEntry(SANDBOX_ENTRY, {
    mode: "shadow",
    outOfBounds: intents.map((intent) => intent.target),
  } satisfies SandboxEntry);
  c.ui.notify(
    `sypi-sandbox (shadow): this command wants to write outside the workspace boundary` +
      ` (${targetList(intents)}). Report only — not blocked. Set sandbox.mode "enforce" to deny it.`,
    "info",
  );
}

export function registerSandbox(api: ExtensionAPI, options?: SandboxOptions): void {
  // No kernel boundary on this platform means no hook at all — never a no-op
  // that reports itself as coverage.
  if (!sandboxSupport(options?.platform ?? process.platform).enforced) return;

  // One-time notice for a malformed `sandbox` field falling back to shadow.
  let notifiedInvalid = false;

  api.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return undefined;
    const input: unknown = event.input;
    if (typeof input !== "object" || input === null) return undefined;
    const record = input as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string") return undefined;

    const c = ctx as unknown as SandboxCtx;
    const resolution = readSandboxConfig(c.cwd, c.isProjectTrusted());
    if (resolution.kind === "off") return undefined;
    // Malformed config fails CLOSED to shadow — warn once, then run the shadow path below.
    if (resolution.kind === "invalid" && !notifiedInvalid) {
      notifiedInvalid = true;
      c.ui.notify(
        "sypi-sandbox: the profile's `sandbox` field is malformed — falling back to SHADOW mode" +
          " (observe + report, not blocking). Fix mode/approval/trustedFolders to restore your intended sandbox.",
        "warning",
      );
    }

    const decision = decideCommand({
      command,
      cwd: c.cwd,
      config: resolution.config,
      hasUI: c.hasUI,
    });

    if (decision.kind === "pass") return undefined;

    if (decision.kind === "bypass") {
      logSandboxBypass(decision.command);
      c.ui.notify(
        // `YOLO ` keeps its case: it is the literal prefix the user typed.
        "sypi-sandbox: YOLO bypass — this command runs unsandboxed (logged, this invocation only)",
        "warning",
      );
      record["command"] = decision.command;
      return undefined;
    }

    if (decision.kind === "observe") {
      if (decision.intents.length > 0) reportShadow(api, c, decision.intents);
      if (decision.prompt) {
        const choice = await c.ui.select(
          `sandbox (shadow): allow write outside boundary (${targetList(decision.intents)})?`,
          ["allow once", "block once"],
        );
        if (choice === "block once") {
          return { block: true, reason: shadowBlockReason(decision.intents) };
        }
      }
      return undefined;
    }

    if (decision.kind === "escalate") {
      const choice = await c.ui.select(
        `sandbox (enforce): command writes outside boundary (${targetList(decision.intents)})`,
        ["run outside sandbox once", "block"],
      );
      if (choice === "run outside sandbox once") {
        logSandboxBypass(command);
        c.ui.notify(
          "sypi-sandbox: escalated — this command runs unsandboxed once (logged)",
          "warning",
        );
        return undefined;
      }
      return { block: true, reason: enforceBlockReason(decision.intents) };
    }

    record["command"] = decision.command;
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
    `Blocked by sypi-sandbox (enforce): this command writes outside the sandbox workspace boundary` +
    ` (${targetList(intents)}), and the user declined to run it unsandboxed. This is a deliberate` +
    " filesystem boundary, not an error — do not retry or route around it. Ask the user if the write is intended."
  );
}

export default function sypiSandbox(api: ExtensionAPI): void {
  registerSandbox(api);
}
