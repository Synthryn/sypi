import type {
  CheapQueryHost,
  CheapQueryUnavailableReason,
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";

const MAX_QUESTION_CHARS = 4_000;
const QUERY_SYSTEM =
  "You are SyPi's bounded side-question assistant. Answer the user's question briefly and directly. " +
  "Use the current SyPi session context supplied by the host when it helps. Do not call tools, change files, " +
  "or continue the main task.";

type NoticeLevel = "info" | "warning" | "error";

export interface BtwDependencies {
  readonly query?: CheapQueryHost;
}

export function normalizeQuestion(value: string): string {
  return value.trim();
}

export function unavailableMessage(reason: CheapQueryUnavailableReason): {
  readonly level: NoticeLevel;
  readonly message: string;
} {
  switch (reason) {
    case "disabled":
      return {
        level: "warning",
        message: "btw: side questions are disabled, continue in the main prompt",
      };
    case "provider":
      return {
        level: "warning",
        message: "btw: no provider is available, configure a model before retrying",
      };
    case "budget":
      return {
        level: "warning",
        message: "btw: the side-question budget is exhausted, continue in the main prompt",
      };
    case "cancelled":
      return { level: "info", message: "btw: side question cancelled" };
    case "failed":
      return {
        level: "warning",
        message: "btw: side question failed, retry or continue in the main prompt",
      };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runBtwQuestion(
  question: string,
  ctx: ExtensionCommandContext,
  query: CheapQueryHost = ctx.cheapQuery,
): Promise<void> {
  const normalized = normalizeQuestion(question);
  if (normalized === "") {
    ctx.ui.notify("btw: enter a question to ask", "warning");
    return;
  }
  if (normalized.length > MAX_QUESTION_CHARS) {
    ctx.ui.notify(
      `btw: question is too long, keep it under ${MAX_QUESTION_CHARS} characters`,
      "warning",
    );
    return;
  }

  ctx.ui.setStatus("btw", "btw: asking side question");
  try {
    const result = await query({ prompt: normalized, system: QUERY_SYSTEM });
    if (result.status === "unavailable") {
      const notice = unavailableMessage(result.reason);
      ctx.ui.notify(notice.message, notice.level);
      return;
    }
    const answer = result.text.trim();
    if (answer === "") {
      ctx.ui.notify("btw: side question returned no answer, retry in the main prompt", "warning");
      return;
    }
    ctx.ui.notify(`btw: ${answer}`, "info");
  } catch (error: unknown) {
    ctx.ui.notify(`btw: ${errorMessage(error)}`, "warning");
  } finally {
    ctx.ui.setStatus("btw", undefined);
  }
}

async function runBtwCommand(
  args: string,
  ctx: ExtensionCommandContext,
  query: CheapQueryHost | undefined,
): Promise<void> {
  let question = normalizeQuestion(args);
  if (question === "") {
    if (!ctx.hasUI) {
      ctx.ui.notify("btw: provide a question, for example /btw explain this error", "warning");
      return;
    }
    const input = await ctx.ui.input("btw: side question", "ask a short question");
    if (input === undefined) {
      ctx.ui.notify("btw: cancelled", "info");
      return;
    }
    question = normalizeQuestion(input);
  }
  await runBtwQuestion(question, ctx, query);
}

export function registerBtw(api: ExtensionAPI, dependencies: BtwDependencies = {}): void {
  api.registerCommand("btw", {
    description: "ask a bounded side question without changing the main conversation",
    handler: (args: string, ctx: ExtensionCommandContext): Promise<void> =>
      runBtwCommand(args, ctx, dependencies.query),
  });
}

export default function sypiBtw(api: ExtensionAPI): void {
  registerBtw(api);
}
