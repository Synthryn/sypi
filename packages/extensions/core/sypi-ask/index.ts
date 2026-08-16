/** The `ask_user` tool: ask the user 1-4 structured questions in one interactive prompt. */
import {
  createAskUserToolDefinition,
  createAskUserToolAdapter,
  FRAME_GLYPHS,
  frameCard,
  genericToolCard,
  padTo,
  createInteractiveToolRegistration,
  mountFramedOverlay,
  type ReviewRow,
  reviewPane,
  type TabPane,
  Tabs,
  toolCardRenderers,
  validateAsk as validateCoreAsk,
  type AskOutcome as CoreAskOutcome,
  type AskQuestion as CoreAskQuestion,
  rule,
  clampLines,
  bindTheme as boundTheme,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type PointerIntent,
  type RenderContext,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { answersFrom, createState, handleKey, keyOf, type AskState } from "./ask-state.ts";

const SQ = FRAME_GLYPHS.square;

export type { AskDetails } from "@synthryn/sypi-coding-agent/extension-api";
export type AskQuestion = CoreAskQuestion;
export type AskOutcome = CoreAskOutcome;
export const validateAsk = validateCoreAsk;

export { answersFrom, createState, handleKey, keyOf };
export type { AskAnswers, AskEffect, AskKey, AskState, QuestionState } from "./ask-state.ts";

// ── rendering (pure, themed via a fake-able Theme slice) ────────────────────

/** The slice of SyPi's Theme the renderer needs (fake-able in tests). */
export type AskStyle = Pick<Theme, "fg" | "bg" | "bold">;

/** Split a line into pieces of at most `size` visible columns (ANSI/wide-aware). */
function chunk(text: string, size: number): string[] {
  const parts: string[] = [];
  const total = visibleWidth(text);
  for (let col = 0; col < total; col += size) parts.push(sliceByColumn(text, col, size));
  return parts;
}

function wrap(text: string, width: number): string[] {
  const max = Math.max(8, width);
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const words = raw.split(/\s+/).filter((word) => word !== "");
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (let word of words) {
      while (word.length > max) {
        if (line !== "") {
          out.push(line);
          line = "";
        }
        out.push(word.slice(0, max));
        word = word.slice(max);
      }
      if (word === "") continue;
      const candidate = line === "" ? word : `${line} ${word}`;
      if (candidate.length <= max) line = candidate;
      else {
        out.push(line);
        line = word;
      }
    }
    if (line !== "") out.push(line);
  }
  return out;
}

const PREVIEW_CAP = 16;

function renderBox(title: string, body: string, width: number, style: AskStyle): string[] {
  const inner = Math.max(10, width - 4);
  const contentLines = body
    .split("\n")
    .flatMap((line) => (visibleWidth(line) <= inner ? [line] : chunk(line, inner)));
  const shown = contentLines.slice(0, PREVIEW_CAP);
  if (contentLines.length > PREVIEW_CAP) {
    shown.push(`… ${contentLines.length - PREVIEW_CAP} more line(s)`);
  }
  const titleText = truncateToWidth(title, inner, "");
  const topFill = rule(SQ.h)(Math.max(0, inner - visibleWidth(titleText)))[0] ?? "";
  const top = `${SQ.tl}${SQ.h} ${titleText} ${topFill}${SQ.tr}`;
  const rows = shown.map(
    (line) =>
      `${style.fg("border", SQ.v)} ${style.fg("toolOutput", padTo(line, inner))} ${style.fg("border", SQ.v)}`,
  );
  const bottom = `${SQ.bl}${rule(SQ.h)(inner + 2)[0] ?? ""}${SQ.br}`;
  return [style.fg("border", top), ...rows, style.fg("border", bottom)];
}

function renderReviewBody(
  questions: readonly AskQuestion[],
  state: AskState,
  width: number,
  style: AskStyle,
): string[] {
  const { answers } = answersFrom(questions, state);
  const rows: ReviewRow[] = questions.map((question, i) => ({
    label: question.header,
    value: answers[question.question] ?? "",
    valid: state.qs[i]?.answered ?? false,
  }));
  const w = Math.max(24, width);
  const body = reviewPane(rows, style)(Math.max(1, w - 4));
  const allOk = state.qs.every((qs) => qs.answered);
  const hint = allOk
    ? "enter: submit · q/esc: cancel"
    : "answer every question, then submit · q/esc: cancel";
  return frameCard(style.bold("review"), body, hint, w, style.fg);
}

function renderQuestionBody(
  questions: readonly AskQuestion[],
  state: AskState,
  index: number,
  width: number,
  style: AskStyle,
  context?: RenderContext,
  onPointer?: (option: number, intent: PointerIntent) => void,
): string[] {
  const w = Math.max(24, width);
  const q = questions[index];
  const qs = state.qs[index];
  if (q === undefined || qs === undefined) return [];
  const lines: string[] = [];
  for (const line of wrap(q.question, w - 2)) lines.push(style.bold(line));
  lines.push("");

  const otherIndex = q.options.length;
  const hasPreview = !q.multiSelect && q.options.some((o) => o.preview !== undefined);
  const sideBySide = hasPreview && w >= 72;
  const leftWidth = sideBySide ? Math.min(44, Math.floor(w * 0.45)) : w;

  const optionLines: string[] = [];
  const optionRegions: Array<{ option: number; row: number; height: number }> = [];
  const pushRow = (
    row: number,
    label: string,
    description: string | undefined,
    recommended?: boolean,
  ): void => {
    const startRow = optionLines.length;
    const isCursor = qs.cursor === row;
    const isSelected = qs.selected.has(row);
    const marker = q.multiSelect ? (isSelected ? "[x]" : "[ ]") : isSelected ? "" : "";
    const head = `${isCursor ? " " : "  "}${marker} ${label}`;
    const badge =
      recommended === true ? ` ${style.bg("selectedBg", style.bold(" Recommended "))}` : "";
    const row0 = `${head}${badge}`;
    optionLines.push(isCursor ? style.fg("accent", row0) : style.fg("text", row0));
    if (description !== undefined) {
      for (const line of wrap(description, leftWidth - 6)) {
        optionLines.push(style.fg("muted", `      ${line}`));
      }
    }
    optionRegions.push({ option: row, row: startRow, height: optionLines.length - startRow });
  };
  q.options.forEach((option, i) => {
    pushRow(i, option.label, option.description, option.recommended);
  });
  const otherLabel = state.editing
    ? `Other: ${state.buffer}▌`
    : qs.otherText !== undefined
      ? `Other: ${qs.otherText}`
      : "Other…";
  pushRow(otherIndex, otherLabel, undefined);

  const optionStart = lines.length;
  if (hasPreview) {
    const cursorOption = q.options[qs.cursor];
    const title = cursorOption?.label ?? "Other";
    const body = cursorOption?.preview ?? "(no preview)";
    if (sideBySide) {
      const box = renderBox(title, body, w - leftWidth - 1, style);
      const rows = Math.max(optionLines.length, box.length);
      for (let r = 0; r < rows; r += 1) {
        lines.push(`${padTo(optionLines[r] ?? "", leftWidth)} ${box[r] ?? ""}`);
      }
    } else {
      lines.push(...optionLines, "", ...renderBox(title, body, w, style));
    }
  } else {
    lines.push(...optionLines);
  }

  for (const region of optionRegions) {
    context?.publish({
      id: `ask-option-${index}-${region.option}`,
      column: 0,
      row: optionStart + region.row,
      width: Math.max(1, leftWidth),
      height: Math.max(1, region.height),
      activateOnRelease: true,
      handlePointer: (intent) => onPointer?.(region.option, intent),
    });
  }

  return lines;
}

/** Context-sensitive key legend for the frame's bottom rule; blank on the review tab, whose card already carries its own submit footer. */
function askLegend(state: AskState, questionCount: number): string {
  if (state.editing) return "enter save · q/esc discard";
  const onReview = questionCount > 1 && state.active === questionCount;
  if (onReview) return "";
  return "↑↓/wheel move · ←→/tab question · space toggle · enter/click select · q/esc cancel";
}

/**
 * Pure overlay renderer: questions + state → themed lines. `framed` is set
 * when mounted inside the centered-overlay frame, which draws the key legend
 * itself; unframed (tests / a degraded mount) the hint is appended here instead.
 */
export function renderAsk(
  questions: readonly AskQuestion[],
  state: AskState,
  width: number,
  style: AskStyle,
  framed = false,
  context?: RenderContext,
  onOptionPointer?: (question: number, option: number, intent: PointerIntent) => void,
  onActiveChange?: (index: number) => void,
  onCancel?: () => void,
): string[] {
  const w = Math.max(24, width);
  const panes: TabPane[] = questions.map((question, i) => ({
    label: question.header,
    valid: state.qs[i]?.answered ?? false,
    body: (bw: number, bodyContext?: RenderContext): string[] =>
      renderQuestionBody(questions, state, i, bw, style, bodyContext, (option, intent) =>
        onOptionPointer?.(i, option, intent),
      ),
  }));
  const showReview = questions.length > 1;
  const tabs = new Tabs(panes, {
    theme: style,
    showLegend: false,
    pointerPrefix: "ask",
    ...(onActiveChange === undefined ? {} : { onActiveChange }),
    ...(onCancel === undefined ? {} : { onCancel }),
    ...(showReview
      ? { review: (bw: number): string[] => renderReviewBody(questions, state, bw, style) }
      : {}),
  });
  tabs.setActive(state.active);
  const lines = tabs.render(w, context);

  if (!framed) {
    const hint = askLegend(state, questions.length);
    if (hint !== "") lines.push("", style.fg("dim", hint));
  }
  return lines;
}

// ── overlay component ────────────────────────────────────────────────────────

export interface AskComponent {
  readonly pointerPolicy: "full" | "none";
  render(width: number, context?: RenderContext): string[];
  handleInput(data: string): void;
  invalidate(): void;
}

/**
 * Build the board Component over a caller-owned `state` (hoisted so the
 * centered frame's legend closure reads the same live state); `finish` fires
 * once on submit or cancel.
 */
function buildAskComponent(
  questions: readonly AskQuestion[],
  state: AskState,
  style: AskStyle,
  finish: (outcome: AskOutcome) => void,
): AskComponent {
  const settle = (effect: ReturnType<typeof handleKey>): void => {
    if (effect === "submit") finish({ cancelled: false, ...answersFrom(questions, state) });
    else if (effect === "cancel") finish({ cancelled: true });
  };
  const handleOptionPointer = (question: number, option: number, intent: PointerIntent): void => {
    if (state.editing) return;
    if (intent.kind === "dismiss") {
      settle(handleKey(questions, state, { kind: "escape" }));
      return;
    }
    state.active = question;
    const questionState = state.qs[question];
    if (questionState === undefined) return;
    if (intent.kind === "scroll") {
      settle(handleKey(questions, state, { kind: intent.delta < 0 ? "up" : "down" }));
      return;
    }
    questionState.cursor = option;
    if (intent.kind === "activate") {
      settle(handleKey(questions, state, { kind: "enter" }));
    }
  };
  return {
    get pointerPolicy(): "full" | "none" {
      return state.editing ? "none" : "full";
    },
    render: (width: number, context?: RenderContext): string[] =>
      clampLines(
        renderAsk(
          questions,
          state,
          width,
          style,
          true,
          context,
          handleOptionPointer,
          (index) => {
            state.active = index;
          },
          () => settle(handleKey(questions, state, { kind: "escape" })),
        ),
        width,
      ),
    handleInput: (data: string): void => {
      const key = keyOf(data);
      if (key === undefined) return;
      settle(handleKey(questions, state, key));
    },
    invalidate: (): void => {},
  };
}

function runBoard(
  ctx: ExtensionContext,
  questions: readonly AskQuestion[],
  signal: AbortSignal | undefined,
): Promise<AskOutcome> {
  const state = createState(questions);
  let controller: ReturnType<typeof mountFramedOverlay<AskOutcome>> | undefined;
  const onAbort = (): void => controller?.cancel();
  controller = mountFramedOverlay<AskOutcome>(
    ctx.ui,
    (_tui, theme, _keybindings, done) => {
      let finished = false;
      const finish = (outcome: AskOutcome): void => {
        if (finished) return;
        finished = true;
        done(outcome);
      };
      // Bind the theme's methods before handing them to core components: a core
      // component calls `fg(role, text)` BARE (e.g. renderSpans inside Tabs), so
      // an unbound `theme.fg` would lose `this` and crash on `this.fgColors`.
      const component = buildAskComponent(questions, state, boundTheme(theme), finish);
      const board: AskComponent & { dispose(): void } = {
        get pointerPolicy(): "full" | "none" {
          return component.pointerPolicy;
        },
        render: (width, context) => component.render(width, context),
        handleInput: (data) => component.handleInput(data),
        invalidate: () => component.invalidate(),
        dispose: (): void => {},
      };
      return board;
    },
    {
      title: "questions",
      size: "medium",
      legend: () => [askLegend(state, questions.length)],
      cancelValue: () => ({ cancelled: true }),
    },
  );
  signal?.addEventListener("abort", onAbort, { once: true });
  return controller.result.finally(() => signal?.removeEventListener("abort", onAbort));
}

// ── extension wiring ─────────────────────────────────────────────────────────

export default function sypiAsk(api: ExtensionAPI): void {
  const transactions = createInteractiveToolRegistration();
  api.on("session_start", async (): Promise<void> => {
    await transactions.start("ask_user");
  });
  api.on("session_shutdown", async (): Promise<void> => {
    await transactions.shutdown();
  });
  transactions.register("ask_user", () =>
    api.registerTool({
      ...createAskUserToolDefinition(
        createAskUserToolAdapter({
          transactions,
          runOverlay: runBoard,
        }),
      ),
      ...toolCardRenderers("ask_user", genericToolCard()),
    }),
  );
}
