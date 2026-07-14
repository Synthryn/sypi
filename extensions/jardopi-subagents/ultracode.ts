/**
 * jardopi-subagents /ultracode — session-scoped orchestration toggle (T-079).
 *
 * `/ultracode` flips a per-session flag (default OFF, reset on every
 * session_start). While ON, a `before_agent_start` handler appends a concise
 * orchestration directive to the turn's (chained) system prompt, steering the
 * main model to decompose substantive work and fan it out through this
 * extension's `agent` tool instead of doing everything inline. Every toggle —
 * and the session reset — writes a `jardopi.ultracode` session entry so the
 * statusline (T-068) can render an indicator. While ON we also bump the
 * thinking level to `xhigh` (Pi clamps to the model's ceiling; non-reasoning
 * models stay `off`) and restore the prior level when toggled OFF.
 *
 * This is prompt-level orchestration over an existing tool — deliberately NOT a
 * JS workflow runtime, which Pi has no primitive for (see the "Design
 * Principles" note in Pi's docs/usage.md: no built-in sub-agent workflow engine).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { EffortLevel } from "./agentdefs.ts";

/** Session-entry type the statusline (T-068) reads to render the indicator. */
export const ULTRACODE_ENTRY = "jardopi.ultracode";

/** Thinking level ultracode bumps to while ON (Pi clamps to model capability). */
const ULTRACODE_LEVEL: EffortLevel = "xhigh";

/**
 * The orchestration directive appended to the system prompt while ON. Kept
 * short and imperative: it changes *how* the main model works a turn, it adds
 * no tools.
 */
export const ORCHESTRATION_DIRECTIVE = `<jardopi-ultracode>
Orchestration mode is ON for this session. For any substantive request:
- Decompose it into independent chunks and fan them out through the \`agent\` tool (op:spawn) — spawn chunks that do not depend on each other in parallel.
- For hard or risky work, run an implement-then-review chain: spawn a builder, then spawn a roster reviewer over its output before accepting it.
- Consolidate the subagents' results into a single answer for the user.
- Stay inline only for trivial turns a single step handles.
</jardopi-ultracode>`;

const USAGE = "/ultracode [on|off|status]";

/** Wire the `/ultracode` command, the directive injection, and the session reset. */
export function registerUltracode(pi: ExtensionAPI): void {
  let on = false;
  // The thinking level captured when we bumped to xhigh, restored on OFF.
  let restoreLevel: EffortLevel | undefined;

  const enterBump = (): void => {
    restoreLevel = pi.getThinkingLevel();
    pi.setThinkingLevel(ULTRACODE_LEVEL);
  };
  const exitBump = (): void => {
    if (restoreLevel !== undefined) {
      pi.setThinkingLevel(restoreLevel);
      restoreLevel = undefined;
    }
  };

  // While ON, append the directive to this turn's chained system prompt. Fires
  // every turn, so the injection tracks the live toggle without a reload.
  pi.on("before_agent_start", async (event) => {
    if (!on) return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${ORCHESTRATION_DIRECTIVE}` };
  });

  // Default OFF every session. The new session owns its own thinking level, so
  // we discard the remembered level rather than restore a defunct session's;
  // the reset entry lets the statusline start clean.
  pi.on("session_start", async () => {
    restoreLevel = undefined;
    on = false;
    pi.appendEntry(ULTRACODE_ENTRY, { on: false });
  });

  pi.registerCommand("ultracode", {
    description: `Toggle session orchestration mode: ${USAGE}`,
    handler: async (args, ctx) => {
      const arg = args.trim().toLowerCase();
      let next: boolean;
      if (arg === "") next = !on;
      else if (arg === "on") next = true;
      else if (arg === "off") next = false;
      else if (arg === "status") {
        ctx.ui.notify(`ultracode: ${on ? "on" : "off"}`, "info");
        return;
      } else {
        ctx.ui.notify(`ultracode: unknown subcommand "${arg}" — ${USAGE}`, "warning");
        return;
      }
      if (next === on) {
        ctx.ui.notify(`ultracode: already ${on ? "on" : "off"}`, "info");
        return;
      }
      on = next;
      if (on) enterBump();
      else exitBump();
      pi.appendEntry(ULTRACODE_ENTRY, { on });
      ctx.ui.notify(
        on
          ? "ultracode: on — orchestration directive active; substantive work fans out to subagents"
          : "ultracode: off — back to inline execution",
        "info",
      );
    },
  });
}
