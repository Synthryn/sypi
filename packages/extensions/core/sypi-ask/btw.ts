import {
  Input,
  clampLines,
  type CancelClaim,
  type Component,
  type PointerIntent,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import {
  mountFramedOverlay,
  type CheapQueryHost,
  type CheapQueryUnavailableReason,
  type ExtensionAPI,
  type ExtensionCommandContext,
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

export const BTW_BOARD_HINT = "enter ask · click ask · esc close";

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

function legendCandidate(width: number): string {
  const room = Math.max(1, Math.floor(width) - 2);
  const candidates = [
    BTW_BOARD_HINT,
    "enter/click ask · esc close",
    "enter ask · esc close",
    "enter/esc ask/close",
    "enter ask · esc",
    "esc",
  ];
  const candidate = candidates.find((text) => visibleWidth(text) <= room);
  return candidate ?? truncateToWidth(candidates.at(-1) ?? "esc", room, "…");
}

export function btwLegend(width: number): string[] {
  return [legendCandidate(Number.isFinite(width) ? width : 1)];
}

function btwTitle(model: ExtensionCommandContext["model"]): string {
  return model === undefined ? BTW_TITLE : `${BTW_TITLE} · ${model.provider}/${model.id}`;
}

function pointerAction(
  intent: PointerIntent,
  target: "input" | "submit",
  setSubmitHovered: (hovered: boolean) => void,
  focusInput: () => void,
  submit: () => void,
  cancel: () => void,
): void {
  if (intent.kind === "dismiss") {
    cancel();
    return;
  }
  if (target === "input") {
    if (intent.kind === "hover" || intent.kind === "activate") {
      setSubmitHovered(false);
      focusInput();
    }
    return;
  }
  if (intent.kind === "hover") {
    setSubmitHovered(true);
  } else if (intent.kind === "activate") {
    setSubmitHovered(true);
    submit();
  }
}

export function createBtwBoard(
  style: BtwStyle,
  done: (question: string | undefined) => void,
  requestRender: () => void = () => {},
): BtwBoard {
  const input = new Input();
  input.focused = true;
  let settled = false;
  let submitHovered = false;

  const finish = (question: string | undefined): void => {
    if (settled) return;
    settled = true;
    done(question);
  };
  const cancel = (): void => finish(undefined);
  const submit = (): void => finish(input.getValue());
  const focusInput = (): void => {
    input.focused = true;
    requestRender();
  };
  input.onSubmit = submit;
  input.onEscape = cancel;

  const handleInput = (data: string): void => {
    input.handleInput(data);
    requestRender();
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event: TuiInputEvent): void => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: (): boolean => !settled,
    settle: cancel,
  };

  return {
    inputLayer,
    cancelClaim,
    cancel,
    render(width: number, context?: RenderContext): string[] {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      const copy = columns < 32 ? BTW_NARROW_COPY : BTW_COPY;
      const lines = [...wrapTextWithAnsi(style.fg("muted", copy), columns)];
      lines.push("");

      const inputRow = lines.length;
      const showSubmit = columns >= 8;
      const submitWidth = showSubmit ? 5 : 0;
      const inputWidth = Math.max(2, columns - submitWidth - (showSubmit ? 1 : 0));
      const rawInput = input.render(inputWidth)[0] ?? "";
      const inputLine = rawInput.startsWith("> ")
        ? `${style.fg("accent", ">")}${rawInput.slice(1)}`
        : rawInput;
      const submitText = submitHovered
        ? style.bg("selectedBg", style.bold(style.fg("accent", "[ask]")))
        : style.fg("accent", " ask ");
      lines.push(showSubmit ? `${inputLine} ${submitText}` : inputLine);
      context?.publish({
        id: BTW_INPUT_REGION,
        column: 0,
        row: inputRow,
        width: Math.min(columns, inputWidth),
        height: 1,
        handlePointer: (intent): void =>
          pointerAction(
            intent,
            "input",
            (hovered) => {
              submitHovered = hovered;
            },
            focusInput,
            submit,
            cancel,
          ),
      });
      if (showSubmit) {
        context?.publish({
          id: BTW_SUBMIT_REGION,
          column: inputWidth + 1,
          row: inputRow,
          width: submitWidth,
          height: 1,
          handlePointer: (intent): void =>
            pointerAction(
              intent,
              "submit",
              (hovered) => {
                submitHovered = hovered;
                requestRender();
              },
              focusInput,
              submit,
              cancel,
            ),
        });
      }
      return clampLines(lines, columns);
    },
    handleInput,
    invalidate: (): void => input.invalidate(),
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

  if (typeof ctx.ui.runBoard === "function") {
    let board: BtwBoard | undefined;
    let cancelled = false;
    const onAbort = (): void => {
      cancelled = true;
      board?.cancel();
    };
    ctx.signal?.addEventListener("abort", onAbort, { once: true });
    if (ctx.signal?.aborted === true) onAbort();
    try {
      const run = await ctx.ui.runBoard<string | undefined>({
        factory: (tui, theme, _keybindings, done): BtwBoard => {
          board = btwBoardFactory(done, () => tui.requestRender(), theme);
          if (cancelled) board.cancel();
          return board;
        },
        frame: {
          title: btwTitle(ctx.model),
          legend: btwLegend,
          cancelValue: (): undefined => undefined,
        },
        dialog: fallback,
        headless: (): undefined => undefined,
      });
      return run.value;
    } finally {
      ctx.signal?.removeEventListener("abort", onAbort);
    }
  }

  let board: BtwBoard | undefined;
  let controller: ReturnType<typeof mountFramedOverlay<string | undefined>> | undefined;
  let cancelled = false;
  const onAbort = (): void => {
    cancelled = true;
    controller?.cancel();
    board?.cancel();
  };
  controller = mountFramedOverlay<string | undefined>(
    ctx.ui,
    (tui, theme, _keybindings, done): BtwBoard => {
      board = btwBoardFactory(done, () => tui.requestRender(), theme);
      if (cancelled) board.cancel();
      return board;
    },
    {
      title: btwTitle(ctx.model),
      legend: btwLegend,
      cancelValue: (): undefined => undefined,
    },
  );
  ctx.signal?.addEventListener("abort", onAbort, { once: true });
  if (ctx.signal?.aborted === true) onAbort();
  try {
    return await controller.result;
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
