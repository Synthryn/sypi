import { sessionTotals } from "@synthryn/sypi-coding-agent";

export const DEFAULT_GOAL_CONFIG = Object.freeze({
  maxContinuations: 50,
  maxOutputTokens: 400_000,
});

const ENTRY_TYPE = "sypi.goal";
const STATUS_KEY = "sypi-goal";

const PARAMETERS = {
  type: "object",
  additionalProperties: false,
  required: ["op"],
  properties: {
    op: {
      type: "string",
      enum: ["write", "read", "clear"],
      description: "write sets active goal, read shows it, clear marks it met",
    },
    text: { type: "string", description: "goal text for op:write" },
    criteria: { type: "string", description: "success criteria for op:write" },
  },
};

function positiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

export function readGoalConfig(ctx) {
  const settings = asRecord(ctx.readScopedSettings("goal")) ?? {};
  return {
    maxContinuations:
      positiveInteger(settings.maxContinuations) ?? DEFAULT_GOAL_CONFIG.maxContinuations,
    maxOutputTokens:
      positiveInteger(settings.maxOutputTokens) ?? DEFAULT_GOAL_CONFIG.maxOutputTokens,
  };
}

export function formatGoal(goal) {
  return `goal: ${goal.text}${goal.criteria === undefined ? "" : `\ncriteria: ${goal.criteria}`}`;
}

export function isGoalEntry(entry) {
  const record = asRecord(entry);
  if (record?.type !== "custom" || record.customType !== ENTRY_TYPE) return false;
  const data = asRecord(record.data);
  if (data?.goal === null) return true;
  const goal = asRecord(data?.goal);
  return (
    typeof goal?.text === "string" &&
    goal.text.trim() !== "" &&
    positiveInteger(goal.continuations) !== undefined
  );
}

export function goalFromEntry(entry) {
  if (!isGoalEntry(entry)) return undefined;
  const goal = asRecord(asRecord(entry).data?.goal);
  if (goal === undefined) return null;
  return {
    text: goal.text.trim(),
    continuations: goal.continuations,
    ...(typeof goal.criteria === "string" ? { criteria: goal.criteria } : {}),
    ...(positiveInteger(goal.tokenBaseline) === undefined
      ? {}
      : { tokenBaseline: goal.tokenBaseline }),
  };
}

function outputTokens(ctx) {
  return sessionTotals(ctx.sessionManager.getEntries())?.output ?? 0;
}

export function setup(pi) {
  let goal = null;

  const persist = () => {
    pi.appendEntry(ENTRY_TYPE, { goal });
  };

  const render = (ctx) => {
    ctx.ui.setStatus(STATUS_KEY, goal === null ? undefined : ` ${goal.text}`);
  };

  const clear = () => {
    const prior = goal?.text;
    goal = null;
    persist();
    return prior;
  };

  const set = (text, criteria, ctx) => {
    goal = {
      text: text.trim(),
      continuations: 0,
      tokenBaseline: outputTokens(ctx),
      ...(criteria === undefined ? {} : { criteria }),
    };
    persist();
    render(ctx);
  };

  pi.registerTool({
    name: "goal",
    label: "Goal",
    description:
      "One active goal with success criteria. write sets it, read shows it, clear marks it met. " +
      "An active goal re-engages work until cleared or its configured backstop trips.",
    parameters: PARAMETERS,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (params.op === "write") {
        if (typeof params.text !== "string" || params.text.trim() === "") {
          return {
            content: [{ type: "text", text: "op:write requires text" }],
            details: undefined,
            isError: true,
          };
        }
        set(params.text, typeof params.criteria === "string" ? params.criteria : undefined, ctx);
        return { content: [{ type: "text", text: `goal set: ${goal.text}` }], details: { goal } };
      }
      if (params.op === "clear") {
        const prior = clear();
        render(ctx);
        return {
          content: [
            {
              type: "text",
              text: prior === undefined ? "no goal was active" : `goal cleared: ${prior}`,
            },
          ],
          details: { goal: null },
        };
      }
      return {
        content: [{ type: "text", text: goal === null ? "no active goal" : formatGoal(goal) }],
        details: { goal },
      };
    },
  });

  pi.registerCommand("goal", {
    description: "Show, set, or clear active goal: /goal [<text> | clear | done]",
    handler: async (args, ctx) => {
      const text = args.trim();
      if (text === "") {
        ctx.ui.notify(goal === null ? "no goal" : formatGoal(goal), "info");
        return;
      }
      if (text.toLowerCase() === "clear" || text.toLowerCase() === "done") {
        const prior = clear();
        render(ctx);
        ctx.ui.notify(
          prior === undefined ? "no goal was active" : `goal cleared: ${prior}`,
          "info",
        );
        return;
      }
      set(text, undefined, ctx);
      ctx.ui.notify(`goal set: ${goal.text}`, "info");
      pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "steer" });
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      const restored = goalFromEntry(entry);
      if (restored !== undefined) goal = restored;
    }
    render(ctx);
  });

  pi.on("agent_settled", async (_event, ctx) => {
    if (goal === null) return;
    const config = readGoalConfig(ctx);
    if (goal.continuations >= config.maxContinuations) return;
    if (outputTokens(ctx) - (goal.tokenBaseline ?? 0) >= config.maxOutputTokens) return;
    goal.continuations += 1;
    persist();
    pi.sendMessage(
      {
        customType: "sypi-goal",
        content: `${formatGoal(goal)}\nContinue working toward it, or call goal op:clear once criteria hold.`,
        display: true,
      },
      { triggerTurn: true, deliverAs: "followUp" },
    );
  });

  pi.on("session_compact", async () => {
    if (goal === null) return;
    pi.sendMessage({ customType: "sypi-goal", content: formatGoal(goal), display: false });
  });
}

export default function goal(pi) {
  setup(pi);
}
