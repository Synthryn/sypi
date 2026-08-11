import {
  Input,
  clampLines,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { mountFramedOverlay } from "@synthryn/sypi-coding-agent/extension-api";
const MAX_QUESTION_CHARS = 4_000;
const QUERY_SYSTEM =
  "You are SyPi's bounded side-question assistant. Answer the user's question briefly and directly. " +
  "Use the current SyPi session context supplied by the host when it helps. Do not call tools, change files, " +
  "or continue the main task.";
const BTW_TITLE = "btw";
const BTW_COPY = "ask without changing the main conversation";
const BTW_NARROW_COPY = "ask a short question";
const BTW_INPUT_REGION = "btw-question-input";
const BTW_SUBMIT_REGION = "btw-submit";
export const BTW_BOARD_HINT = "enter submit · click field · esc cancel";
function legendCandidate(width) {
  const room = Math.max(1, Math.floor(width) - 2);
  const candidates = [
    BTW_BOARD_HINT,
    "enter submit · esc cancel",
    "enter/esc submit/cancel",
    "esc cancel",
    "enter submit",
    "esc",
  ];
  const candidate = candidates.find((text) => visibleWidth(text) <= room);
  return candidate ?? truncateToWidth(candidates.at(-1) ?? "esc", room, "…");
}
export function btwLegend(width) {
  return [legendCandidate(Number.isFinite(width) ? width : 1)];
}
function pointerAction(intent, target, setSubmitHovered, focusInput, submit, cancel) {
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
export function createBtwBoard(style, done, requestRender = () => {}) {
  const input = new Input();
  input.focused = true;
  let settled = false;
  let submitHovered = false;
  const finish = (question) => {
    if (settled) return;
    settled = true;
    done(question);
  };
  const cancel = () => finish(undefined);
  const submit = () => finish(input.getValue());
  const focusInput = () => {
    input.focused = true;
    requestRender();
  };
  input.onSubmit = submit;
  input.onEscape = cancel;
  const handleInput = (data) => {
    input.handleInput(data);
    requestRender();
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  const cancelClaim = {
    rung: "focused-layer",
    isActive: () => !settled,
    settle: cancel,
  };
  return {
    inputLayer,
    cancelClaim,
    cancel,
    render(width, context) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      const copy = columns < 32 ? BTW_NARROW_COPY : BTW_COPY;
      const lines = [style.bold("side question"), ""];
      lines.push(...wrapTextWithAnsi(style.fg("muted", copy), columns));
      lines.push("");
      const inputRow = lines.length;
      const inputLines = input
        .render(Math.max(2, columns))
        .map((line) => style.bg("selectedBg", style.fg("text", line)));
      lines.push(...inputLines);
      context?.publish({
        id: BTW_INPUT_REGION,
        column: 0,
        row: inputRow,
        width: columns,
        height: inputLines.length,
        handlePointer: (intent) =>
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
      lines.push("");
      const submitRow = lines.length;
      const submitText = submitHovered
        ? style.bg("selectedBg", style.bold(style.fg("accent", "→ submit")))
        : style.fg("muted", "  submit");
      lines.push(submitText);
      context?.publish({
        id: BTW_SUBMIT_REGION,
        column: 0,
        row: submitRow,
        width: columns,
        height: 1,
        handlePointer: (intent) =>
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
      return clampLines(lines, columns);
    },
    handleInput,
    invalidate: () => input.invalidate(),
  };
}
function btwBoardFactory(done, requestRender, style) {
  return createBtwBoard(style, done, requestRender);
}
async function runBtwBoard(ctx) {
  const fallback = () => ctx.ui.input("btw: side question", "ask a short question");
  if (ctx.mode !== "tui" || !ctx.hasUI) return fallback();
  if (typeof ctx.ui.runBoard === "function") {
    let board;
    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      board?.cancel();
    };
    ctx.signal?.addEventListener("abort", onAbort, { once: true });
    if (ctx.signal?.aborted === true) onAbort();
    try {
      const run = await ctx.ui.runBoard({
        factory: (tui, theme, _keybindings, done) => {
          board = btwBoardFactory(done, () => tui.requestRender(), theme);
          if (cancelled) board.cancel();
          return board;
        },
        frame: {
          title: BTW_TITLE,
          legend: btwLegend,
          cancelValue: () => undefined,
        },
        dialog: fallback,
        headless: () => undefined,
      });
      return run.value;
    } finally {
      ctx.signal?.removeEventListener("abort", onAbort);
    }
  }
  let board;
  let controller;
  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    controller?.cancel();
    board?.cancel();
  };
  controller = mountFramedOverlay(
    ctx.ui,
    (tui, theme, _keybindings, done) => {
      board = btwBoardFactory(done, () => tui.requestRender(), theme);
      if (cancelled) board.cancel();
      return board;
    },
    {
      title: BTW_TITLE,
      legend: btwLegend,
      cancelValue: () => undefined,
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
export function normalizeQuestion(value) {
  return value.trim();
}
export function unavailableMessage(reason) {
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
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
export async function runBtwQuestion(question, ctx, query = ctx.cheapQuery) {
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
  } catch (error) {
    ctx.ui.notify(`btw: ${errorMessage(error)}`, "warning");
  } finally {
    ctx.ui.setStatus("btw", undefined);
  }
}
async function runBtwCommand(args, ctx, query) {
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
export function registerBtw(api, dependencies = {}) {
  api.registerCommand("btw", {
    description: "ask a bounded side question without changing the main conversation",
    handler: (args, ctx) => runBtwCommand(args, ctx, dependencies.query),
  });
}
export default function sypiBtw(api) {
  registerBtw(api);
}
