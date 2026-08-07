/** Session-entry type the statusline reads to render the indicator. */
export const ULTRACODE_ENTRY = "sypi.ultracode";
/** Thinking level ultracode bumps to while ON (SyPi clamps to model capability). */
const ULTRACODE_LEVEL = "xhigh";
/** The orchestration directive appended to the system prompt while on. Kept
 *  short and imperative — changes how the main model works a turn, adds no tools. */
export const ORCHESTRATION_DIRECTIVE = `<sypi-ultracode>
Orchestration mode is ON for this session. For any substantive request:
- Decompose it into independent chunks and fan them out through the \`agent\` tool (op:spawn) — spawn chunks that do not depend on each other in parallel.
- For hard or risky work, run an implement-then-review chain: spawn a builder, then spawn a roster reviewer over its output before accepting it.
- Consolidate the subagents' results into a single answer for the user.
- Stay inline only for trivial turns a single step handles.
</sypi-ultracode>`;
const USAGE = "/agents ultra [on|off|status]";
/**
 * Wire the directive injection and the session reset, returning the subcommand
 * handler `/agents` dispatches `ultra` to.
 */
export function registerUltracode(api) {
  let on = false;
  // The thinking level captured when we bumped to xhigh, restored on OFF.
  let restoreLevel;
  const enterBump = () => {
    restoreLevel = api.getThinkingLevel();
    api.setThinkingLevel(ULTRACODE_LEVEL);
  };
  const exitBump = () => {
    if (restoreLevel !== undefined) {
      api.setThinkingLevel(restoreLevel);
      restoreLevel = undefined;
    }
  };
  api.on("before_agent_start", async (event) => {
    if (!on) return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${ORCHESTRATION_DIRECTIVE}` };
  });
  // Default off every session — a new session owns its own thinking level,
  // so the remembered one is discarded rather than restored.
  api.on("session_start", async () => {
    restoreLevel = undefined;
    on = false;
    api.appendEntry(ULTRACODE_ENTRY, { on: false });
  });
  return (arg, ctx) => {
    let next;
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
    api.appendEntry(ULTRACODE_ENTRY, { on });
    ctx.ui.notify(
      on
        ? "ultracode: on — orchestration directive active; substantive work fans out to subagents"
        : "ultracode: off — back to inline execution",
      "info",
    );
  };
}
