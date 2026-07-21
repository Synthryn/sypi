/**
 * jardopi-osc — free terminal-native polish behind profile toggles.
 *
 * Three OSC escape families, each capability-detected and profile-gated. OSC 133
 * and OSC 9;4 are pure stdout control sequences and cost ZERO model tokens. OSC 8
 * is the exception: its bytes ride along in tool-result content, so it adds a
 * small, bounded, cache-stable per-citation cost — hence it is the most
 * conservative of the three (see below):
 *
 *   - OSC 8   makes `file:line` citations in tool results clickable (jump to
 *             source). This is the one family whose bytes ride along in
 *             tool-result content, so it is the most conservative: default off,
 *             only ever applied on a detected hyperlink-capable interactive
 *             terminal, and skipped for any text that already carries escapes.
 *   - OSC 133 drops prompt/output/finished marks around each turn, so a
 *             shell-integration terminal can jump between turns in scrollback and
 *             flag a failed one by its exit status.
 *   - OSC 9;4 drives dock/taskbar/tab progress for the span of an agent run —
 *             the "is it still working?" signal for an unattended night run.
 *
 * Safety: every emission is gated on `ctx.hasUI && ctx.mode === "tui"`, so a
 * headless / json / rpc context (a subagent whose stdout is a parent channel)
 * is never written to. Capability detection additionally requires a
 * real TTY, so a redirected stream emits nothing. On an unsupported terminal the
 * relevant handlers are never even registered — a true no-op.
 *
 * L1: imports only jardopi-core. L2: registers NO model-facing tool — these are
 * render/terminal hooks and profile toggles. L3: no state; the toggles live in
 * the profile JSON, read defensively (core's Profile omits the `osc` key).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isStaleContextError } from "../../core/index.ts";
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
  readConfig: (cwd: string) => OscConfig;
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

/**
 * Only "tui" with a live UI renders to the shared terminal stream. Every other
 * mode ("json"/"rpc"/"print", or a headless run) leaves the stream to its owner
 * — most importantly a subagent whose stdout is the parent channel.
 */
function isInteractive(ctx: ExtensionContext): boolean {
  try {
    return ctx.hasUI === true && ctx.mode === "tui";
  } catch (error) {
    // session_shutdown (and a late agent_* event) can deliver a ctx already
    // invalidated by a session replacement/reload — any property read then
    // throws Pi's stale guard. A stale ctx is by definition not interactive,
    // so degrade to a no-op; anything that is not the staleness error still
    // propagates (see core/stale.ts).
    if (isStaleContextError(error)) return false;
    throw error;
  }
}

/** True when the turn ended in an error, derived from its tool results. */
function turnFailed(toolResults: readonly unknown[]): boolean {
  return toolResults.some(
    (result) =>
      typeof result === "object" &&
      result !== null &&
      (result as { isError?: unknown }).isError === true,
  );
}

/**
 * Wire the OSC handlers against injected deps. Handlers are registered per
 * capability, so an unsupported terminal gets none; each then re-reads the
 * profile toggle per event (cheap, always fresh, no watcher) and re-checks the
 * interactive gate before writing.
 */
export function createOscExtension(pi: ExtensionAPI, deps: OscDeps): void {
  const { write, caps, readConfig } = deps;

  // OSC 8 — clickable file:line in tool results (the one content-touching path).
  if (caps.hyperlinks) {
    pi.on("tool_result", (event, ctx) => {
      if (!isInteractive(ctx)) return undefined;
      if (!readConfig(ctx.cwd).hyperlinks) return undefined;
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

  // OSC 133 — prompt/output marks at turn start, finished mark (with exit
  // status) at turn end.
  if (caps.marks) {
    pi.on("turn_start", (_event, ctx) => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd).marks) return;
      write(promptMark() + outputMark());
    });
    pi.on("turn_end", (event, ctx) => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd).marks) return;
      write(commandFinishedMark(turnFailed(event.toolResults) ? 1 : 0));
    });
  }

  // OSC 9;4 — indeterminate progress across the agent run. Set at the loop
  // start; cleared at loop end, at settle, and at shutdown (idempotent, so a
  // host that fires only a subset still ends clean).
  if (caps.progress) {
    pi.on("agent_start", (_event, ctx) => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd).progress) return;
      write(progressIndeterminate());
    });
    const clear = (_event: unknown, ctx: ExtensionContext): void => {
      if (!isInteractive(ctx)) return;
      if (!readConfig(ctx.cwd).progress) return;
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
