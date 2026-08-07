import { sessionTotals } from "@synthryn/sypi-coding-agent/extension-api";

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

export function formatGoal(activeGoal) {
  return `goal: ${activeGoal.text}${activeGoal.criteria === undefined ? "" : `\ncriteria: ${activeGoal.criteria}`}`;
}

export function isGoalEntry(entry) {
  const record = asRecord(entry);
  if (record?.type !== "custom" || record.customType !== ENTRY_TYPE) return false;
  const data = asRecord(record.data);
  if (data?.goal === null) return true;
  const entryGoal = asRecord(data?.goal);
  return (
    typeof entryGoal?.text === "string" &&
    entryGoal.text.trim() !== "" &&
    positiveInteger(entryGoal.continuations) !== undefined
  );
}

export function goalFromEntry(entry) {
  if (!isGoalEntry(entry)) return undefined;
  const entryGoal = asRecord(asRecord(entry).data?.goal);
  if (entryGoal === undefined) return null;
  return {
    text: entryGoal.text.trim(),
    continuations: entryGoal.continuations,
    ...(typeof entryGoal.criteria === "string" ? { criteria: entryGoal.criteria } : {}),
    ...(positiveInteger(entryGoal.tokenBaseline) === undefined
      ? {}
      : { tokenBaseline: entryGoal.tokenBaseline }),
  };
}

function outputTokens(ctx) {
  return sessionTotals(ctx.sessionManager.getEntries())?.output ?? 0;
}

export function setup(api) {
  let activeGoal = null;

  const persist = () => {
    api.appendEntry(ENTRY_TYPE, { goal: activeGoal });
  };

  const render = (ctx) => {
    ctx.ui.setStatus(STATUS_KEY, activeGoal === null ? undefined : ` ${activeGoal.text}`);
  };

  const clear = () => {
    const prior = activeGoal?.text;
    activeGoal = null;
    persist();
    return prior;
  };

  const set = (text, criteria, ctx) => {
    activeGoal = {
      text: text.trim(),
      continuations: 0,
      tokenBaseline: outputTokens(ctx),
      ...(criteria === undefined ? {} : { criteria }),
    };
    persist();
    render(ctx);
  };

  api.registerTool({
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
        return {
          content: [{ type: "text", text: `goal set: ${activeGoal.text}` }],
          details: { goal: activeGoal },
        };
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
        content: [
          { type: "text", text: activeGoal === null ? "no active goal" : formatGoal(activeGoal) },
        ],
        details: { goal: activeGoal },
      };
    },
  });

  api.registerCommand("goal", {
    description: "Show, set, or clear active goal: /goal [<text> | clear | done]",
    handler: async (args, ctx) => {
      const text = args.trim();
      if (text === "") {
        ctx.ui.notify(activeGoal === null ? "no goal" : formatGoal(activeGoal), "info");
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
      ctx.ui.notify(`goal set: ${activeGoal.text}`, "info");
      api.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "steer" });
    },
  });

  api.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      const restored = goalFromEntry(entry);
      if (restored !== undefined) activeGoal = restored;
    }
    render(ctx);
  });

  api.on("agent_settled", async (_event, ctx) => {
    if (activeGoal === null) return;
    const config = readGoalConfig(ctx);
    if (activeGoal.continuations >= config.maxContinuations) return;
    if (outputTokens(ctx) - (activeGoal.tokenBaseline ?? 0) >= config.maxOutputTokens) return;
    activeGoal.continuations += 1;
    persist();
    api.sendMessage(
      {
        customType: "sypi-goal",
        content: `${formatGoal(activeGoal)}\nContinue working toward it, or call goal op:clear once criteria hold.`,
        display: true,
      },
      { triggerTurn: true, deliverAs: "followUp" },
    );
  });

  api.on("session_compact", async () => {
    if (activeGoal === null) return;
    api.sendMessage({ customType: "sypi-goal", content: formatGoal(activeGoal), display: false });
  });
}

export default function goalExtension(api) {
  setup(api);
}
