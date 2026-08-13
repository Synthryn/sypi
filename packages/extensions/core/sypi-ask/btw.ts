import {
  clampLines,
  type CancelClaim,
  type Component,
  type RenderContext,
  type TuiInputLayer,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import {
  Form,
  legend,
  mountBoard,
  type BoardHost,
  type CheapQueryHost,
  type CheapQueryUnavailableReason,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type FormTheme,
  type Theme,
} from "@synthryn/sypi-coding-agent/extension-api";

const MAX_QUESTION_CHARS = 4_000;
const QUERY_SYSTEM =
  "You are SyPi's bounded side-question assistant. Answer the user's question briefly and directly. " +
  "Use the current SyPi session context supplied by the host when it helps. Do not call tools, change files, " +
  "or continue the main task.";

type NoticeLevel = "info" | "warning" | "error";

const BTW_TITLE = "btw";
const BTW_COPY = "ask without changing the main conversation";
const BTW_NARROW_COPY = "ask a short question";
const BTW_INPUT_REGION = "btw-question-input";
const BTW_SUBMIT_REGION = "btw-submit";

const EMPTY_FRAME_LEGEND = legend({ bindings: [] });

export type BtwStyle = Pick<Theme, "fg" | "bg" | "bold">;

export interface BtwBoard extends Component {
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;
  readonly cancel: () => void;
  handleInput(data: string): void;
}

export interface BtwDependencies {
  readonly query?: CheapQueryHost;
}

function btwTitle(model: ExtensionCommandContext["model"]): string {
  return model === undefined ? BTW_TITLE : `${BTW_TITLE} · ${model.provider}/${model.id}`;
}

function btwFormTheme(style: BtwStyle): FormTheme {
  return {
    selectedPrefix: (text): string => style.fg("accent", text),
    selectedText: (text): string => style.fg("accent", text),
    description: (text): string => style.fg("muted", text),
    scrollInfo: (text): string => style.fg("muted", text),
    noMatch: (text): string => style.fg("muted", text),
    label: (text, focused): string =>
      focused ? style.bold(style.fg("accent", text)) : style.bold(text),
    value: (text, focused): string => style.fg(focused ? "accent" : "muted", text),
    fieldDescription: (text): string => style.fg("muted", text),
    error: (text): string => style.fg("error", text),
    action: (_text, enabled): string =>
      enabled ? style.bold(style.fg("accent", "[ask]")) : style.fg("dim", "[ask]"),
    legend: (text): string => style.fg("dim", text),
  };
}

function formRenderContext(
  context: RenderContext,
  rowOffset: number,
  columnOffset = 0,
): RenderContext {
  return {
    publish(region): void {
      context.publish({
        ...region,
        id:
          region.id === "form-field-0"
            ? BTW_INPUT_REGION
            : region.id === "form-submit"
              ? BTW_SUBMIT_REGION
              : region.id,
        row: rowOffset + region.row,
        column: columnOffset + region.column,
      });
    },
    offset(rows, columns = 0): RenderContext {
      return formRenderContext(context, rowOffset + rows, columnOffset + columns);
    },
  };
}

export function createBtwBoard(
  style: BtwStyle,
  done: (question: string | undefined) => void,
  requestRender: () => void = () => {},
): BtwBoard {
  let settled = false;

  const finish = (question: string | undefined): void => {
    if (settled) return;
    settled = true;
    done(question);
  };
  const fields = [
    {
      kind: "text",
      key: "question",
      label: "question",
      initialValue: "",
      placeholder: BTW_NARROW_COPY,
    },
  ] as const;
  const form = new Form({
    fields,
    theme: btwFormTheme(style),
    requestRender,
    onSubmit: ({ question }): void => finish(question),
    onCancel: (): void => finish(undefined),
  });
  const cancel = (): void => {
    form.cancel();
  };

  return {
    inputLayer: form.inputLayer,
    cancelClaim: form.cancelClaim,
    cancel,
    render(width: number, context?: RenderContext): string[] {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      const copy = columns < 32 ? BTW_NARROW_COPY : BTW_COPY;
      const lines = [...wrapTextWithAnsi(style.fg("muted", copy), columns)];
      lines.push("");
      lines.push(
        ...form.render(
          columns,
          context === undefined ? undefined : formRenderContext(context, lines.length),
        ),
      );
      return clampLines(lines, columns);
    },
    handleInput: (data): void => form.handleInput(data),
    invalidate: (): void => form.invalidate(),
    dispose: (): void => {
      form.dispose();
    },
  };
}

function btwBoardFactory(
  done: (question: string | undefined) => void,
  requestRender: () => void,
  style: BtwStyle,
): BtwBoard {
  return createBtwBoard(style, done, requestRender);
}

async function runBtwBoard(ctx: ExtensionCommandContext): Promise<string | undefined> {
  const fallback = (): Promise<string | undefined> =>
    ctx.ui.input("btw: side question", "ask a short question");

  if (ctx.mode !== "tui" || !ctx.hasUI) return fallback();

  let board: BtwBoard | undefined;
  let cancelled = false;
  const onAbort = (): void => {
    cancelled = true;
    board?.cancel();
  };
  ctx.signal?.addEventListener("abort", onAbort, { once: true });
  if (ctx.signal?.aborted === true) onAbort();
  try {
    return await mountBoard<string | undefined>(
      ctx,
      (done, host: BoardHost): BtwBoard => {
        board = btwBoardFactory(done, host.requestRender, host.theme);
        if (cancelled) board.cancel();
        return board;
      },
      {
        height: "centered",
        title: btwTitle(ctx.model),
        legend: EMPTY_FRAME_LEGEND,
        cancelValue: (): undefined => undefined,
        dialog: fallback,
        headless: (): undefined => undefined,
      },
    );
  } finally {
    ctx.signal?.removeEventListener("abort", onAbort);
  }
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
    const input = await runBtwBoard(ctx);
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
