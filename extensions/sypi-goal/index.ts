/**
 * sypi-goal — one persistent goal (no todos) with success criteria. When the
 * agent settles while a goal is active, a continuation message re-engages it
 * until the goal is cleared or a backstop trips.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import { sessionTotals } from "../../core/session-usage.ts";

const ENTRY_TYPE = "sypi.goal";
const STATUS_KEY = "sypi-goal";
/**
 * Dual backstop so a never-cleared goal cannot loop forever: stops at whichever
 * trips first, a continuation count or output tokens spent since goal-write.
 */
const MAX_CONTINUATIONS = 50;
const MAX_OUTPUT_TOKENS = 400_000;

export interface GoalState {
  text: string;
  criteria?: string;
  continuations: number;
  /** Output tokens spent at goal-write; the token backstop measures from here. */
  tokenBaseline?: number;
}

interface GoalEntryData {
  goal: GoalState | null;
}

function isGoalEntry(entry: unknown): entry is { customType: string; data: GoalEntryData } {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  return record["type"] === "custom" && record["customType"] === ENTRY_TYPE;
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("write"), Type.Literal("read"), Type.Literal("clear")], {
    description: "write: set the active goal · read: show it · clear: mark it done",
  }),
  text: Type.Optional(Type.String({ description: "The goal (op:write)" })),
  criteria: Type.Optional(Type.String({ description: "Success criteria (op:write)" })),
});

export default function (pi: ExtensionAPI): void {
  let goal: GoalState | null = null;

  const persist = (): void => {
    pi.appendEntry(ENTRY_TYPE, { goal } satisfies GoalEntryData);
  };

  const render = (ctx: { ui: { setStatus: (key: string, text?: string) => void } }): void => {
    if (goal === null) ctx.ui.setStatus(STATUS_KEY, undefined);
    else ctx.ui.setStatus(STATUS_KEY, ` ${goal.text}`);
  };

  pi.registerTool({
    ...toolCardRenderers(
      "goal",
      genericToolCard({ target: (args: unknown) => strArg(args, "op") ?? "" }),
    ),
    name: "goal",
    label: "Goal",
    description:
      "The one active goal with success criteria. goal op:write sets it, op:read shows it, " +
      "op:clear marks it met. While a goal is active the agent is re-engaged until cleared.",
    parameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (params.op === "write") {
        if (params.text === undefined || params.text.trim() === "") {
          return {
            content: [{ type: "text", text: "op:write requires text" }],
            details: undefined,
            isError: true,
          };
        }
        goal = {
          text: params.text.trim(),
          continuations: 0,
          tokenBaseline: sessionTotals(ctx.sessionManager.getEntries())?.output ?? 0,
          ...(params.criteria !== undefined ? { criteria: params.criteria } : {}),
        };
        persist();
        render(ctx);
        return {
          content: [{ type: "text", text: `goal set: ${goal.text}` }],
          details: { goal },
        };
      }
      if (params.op === "clear") {
        const had = goal?.text;
        goal = null;
        persist();
        render(ctx);
        return {
          content: [
            {
              type: "text",
              text: had === undefined ? "no goal was active" : `goal cleared: ${had}`,
            },
          ],
          details: { goal: null },
        };
      }
      return {
        content: [
          {
            type: "text",
            text:
              goal === null
                ? "no active goal"
                : `goal: ${goal.text}${goal.criteria !== undefined ? `\ncriteria: ${goal.criteria}` : ""}`,
          },
        ],
        details: { goal },
      };
    },
  });

  // Human-facing /goal — shares the one `goal` var + persist()/render() with
  // the tool above, so command, tool, footer, and continuation loop never diverge.
  pi.registerCommand("goal", {
    description: "Show, set, or clear the active goal: /goal [<text> | clear | done]",
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      if (trimmed === "") {
        ctx.ui.notify(
          goal === null
            ? "no goal"
            : `goal: ${goal.text}${goal.criteria !== undefined ? `\ncriteria: ${goal.criteria}` : ""}`,
          "info",
        );
        return;
      }
      const keyword = trimmed.toLowerCase();
      if (keyword === "clear" || keyword === "done") {
        const had = goal?.text;
        goal = null;
        persist();
        render(ctx);
        ctx.ui.notify(had === undefined ? "no goal was active" : `goal cleared: ${had}`, "info");
        return;
      }
      goal = { text: trimmed, continuations: 0 };
      persist();
      render(ctx);
      ctx.ui.notify(`goal set: ${goal.text}`, "info");
      // /goal <text> immediately starts the turn, like typing the message.
      if (ctx.isIdle()) {
        pi.sendUserMessage(trimmed);
      } else {
        pi.sendUserMessage(trimmed, { deliverAs: "steer" });
      }
    },
  });

  // Restore across reload/resume from session entries.
  pi.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      if (isGoalEntry(entry)) goal = entry.data.goal;
    }
    render(ctx);
  });

  // Continuation loop: agent settled + active goal → re-engage, unless a
  // backstop trips (continuation count OR output tokens since goal-write).
  pi.on("agent_settled", async (_event, ctx) => {
    if (goal === null) return;
    if (goal.continuations >= MAX_CONTINUATIONS) return;
    const output = sessionTotals(ctx.sessionManager.getEntries())?.output ?? 0;
    if (output - (goal.tokenBaseline ?? 0) >= MAX_OUTPUT_TOKENS) return;
    goal.continuations += 1;
    persist();
    pi.sendMessage(
      {
        customType: "sypi-goal",
        content:
          `Goal still active: ${goal.text}` +
          `${goal.criteria !== undefined ? `\nSuccess criteria: ${goal.criteria}` : ""}` +
          "\nContinue working toward it, or call goal op:clear once the criteria hold.",
        display: true,
      },
      { triggerTurn: true, deliverAs: "followUp" },
    );
  });

  // Goal survival across compaction: a lossy summary can drop the active
  // goal, so re-state it in the fresh context. Passive (no triggerTurn) so it
  // never spends a continuation from the agent_settled cap.
  pi.on("session_compact", async (_event, _ctx) => {
    if (goal === null) return;
    pi.sendMessage({
      customType: "sypi-goal",
      content:
        `Goal still active: ${goal.text}` +
        `${goal.criteria !== undefined ? `\nSuccess criteria: ${goal.criteria}` : ""}`,
      display: false,
    });
  });
}
