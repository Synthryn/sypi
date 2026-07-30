/**
 * sypi-osc: free terminal-native polish behind profile toggles.
 *
 * Three OSC escape families, each capability-detected and profile-gated:
 *   - OSC 8   clickable `file:line` citations in tool results. The one family
 *             whose bytes ride along in tool-result content, so it is the most
 *             conservative: default off, gated on a detected hyperlink-capable
 *             terminal, skipped for text that already carries escapes.
 *   - OSC 133 prompt/output/finished marks around each turn.
 *   - OSC 9;4 dock/taskbar/tab progress across an agent run.
 *
 * Every emission is gated on `ctx.hasUI && ctx.mode === "tui"`, so a headless /
 * json / rpc context is never written to; capability detection additionally
 * requires a real TTY. On an unsupported terminal the handlers are never even
 * registered.
 */
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { isStaleContextError } from "../../core/stale.ts";
import { type OscConfig, readOscConfig } from "./config.ts";
import { linkifyCitations } from "./linkify.ts";
import {
  commandFinishedMark,
  outputMark,
  progressClear,
  progressIndeterminate,
  promptMark,
} from "./osc.ts";
import { detectTerminal, type TerminalCaps } from "./terminal.ts";

/** Injectable seams so the wiring is testable without a real TTY or profile. */
export interface OscDeps {
  /** Emit raw bytes to the terminal (defaults to process.stdout). */
  write: (bytes: string) => void;
  /** Detected terminal capabilities (defaults to a live env probe). */
  caps: TerminalCaps;
  /** Resolve the active profile's toggles (defaults to the profile reader). */
  readConfig: (cwd: string, projectTrusted?: boolean) => OscConfig;
}

function defaultDeps(): OscDeps {
  return {
    write: (bytes: string): void => {
      process.stdout.write(bytes);
    },
    caps: detectTerminal(process.env, process.stdout.isTTY === true),
    readConfig: readOscConfig,
  };
}

/** Only "tui" with a live UI renders to the shared terminal stream; a
 * subagent whose stdout is the parent channel leaves the stream alone. */
function isInteractive(ctx: ExtensionContext): boolean {
  try {
    return ctx.hasUI === true && ctx.mode === "tui";
  } catch (error) {
    // A late/shutdown event can deliver a ctx already invalidated by a session
    // reload, where any property read throws Pi's stale guard: treat as non-interactive.
    if (isStaleContextError(error)) return false;
    throw error;
  }
}

function turnFailed(toolResults: readonly unknown[]): boolean {
  return toolResults.some(
    (result) =>
      typeof result === "object" &&
      result !== null &&
      (result as { isError?: unknown }).isError === true,
  );
}

/**
 * Handlers are registered per capability, so an unsupported terminal gets
 * none; each re-reads the profile toggle per event (no watcher needed).
 */
export function createOscExtension(pi: ExtensionAPI, deps: OscDeps): void {
  const { write, caps, readConfig } = deps;

  // OSC 8: clickable file:line in tool results (the one content-touching path).
  if (caps.hyperlinks) {
    pi.on("tool_result", (event, ctx) => {
      if (!isInteractive(ctx)) return undefined;
      if (!readConfig(ctx.cwd, ctx.isProjectTrusted()).hyperlinks) return undefined;
      let changed = false;
      const content = event.content.map((item) => {
        if (item.type !== "text") return item;
        const linked = linkifyCitations(item.text, ctx.cwd);
        if (linked === item.text) return item;
        changed = true;
        return { ...item, text: linked };
      });
      return changed ? { content } : undefined;
    });
  }

  // OSC 133: prompt/output marks at turn start, finished mark (with exit
  // status) at turn end.
  if (caps.marks) {
    pi.on("turn_start", (_event, ctx) => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd, ctx.isProjectTrusted()).marks) return;
      write(promptMark() + outputMark());
    });
    pi.on("turn_end", (event, ctx) => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd, ctx.isProjectTrusted()).marks) return;
      write(commandFinishedMark(turnFailed(event.toolResults) ? 1 : 0));
    });
  }

  // OSC 9;4: set at run start, cleared at end/settle/shutdown (idempotent).
  if (caps.progress) {
    pi.on("agent_start", (_event, ctx) => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd, ctx.isProjectTrusted()).progress) return;
      write(progressIndeterminate());
    });
    const clear = (_event: unknown, ctx: ExtensionContext): void => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd, ctx.isProjectTrusted()).progress) return;
      write(progressClear());
    };
    pi.on("agent_end", clear);
    pi.on("agent_settled", clear);
    pi.on("session_shutdown", clear);
  }
}

export default function (pi: ExtensionAPI): void {
  createOscExtension(pi, defaultDeps());
}
