/**
 * jardopi-subagents /ultracode — session-scoped orchestration toggle.
 *
 * `/ultracode` flips a per-session flag (default off, reset each
 * session_start). While on, a `before_agent_start` handler appends an
 * orchestration directive to the system prompt, steering the main model to
 * fan substantive work out through the `agent` tool. Also bumps the
 * thinking level to `xhigh`, restored when toggled off.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { EffortLevel } from "./agentdefs.ts";

/** Session-entry type the statusline reads to render the indicator. */
export const ULTRACODE_ENTRY = "jardopi.ultracode";

/** Thinking level ultracode bumps to while ON (Pi clamps to model capability). */
const ULTRACODE_LEVEL: EffortLevel = "xhigh";

/** The orchestration directive appended to the system prompt while on. Kept
 *  short and imperative — changes how the main model works a turn, adds no tools. */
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

  pi.on("before_agent_start", async (event) => {
    if (!on) return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${ORCHESTRATION_DIRECTIVE}` };
  });

  // Default off every session — a new session owns its own thinking level,
  // so the remembered one is discarded rather than restored.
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
