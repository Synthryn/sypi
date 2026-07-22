/**
 * jardopi-ask — AskUserQuestion-style structured question tool.
 *
 * One `ask_user` tool the agent calls mid-loop to ask the user 1-4 structured
 * questions in a single prompt: per question a short header chip (≤12 chars),
 * 2-4 described options, optional per-option preview (single-select only,
 * rendered side-by-side), per-question multiSelect, and an always-available
 * free-text "Other" escape. In the TUI the prompt is a themed centered-overlay
 * board (Tab or ←/→ between question tabs and, for multi-question
 * prompts, a trailing review/submit tab; ↑/↓ move, Space toggles, Return
 * advances then submits, Escape cancels); dialog-capable non-TUI modes fall
 * back to `ui.select` / `ui.input` flows; headless contexts auto-select each
 * question's `recommended` option (else the first) and say so. Returns an
 * answers map (question text → answer, multi-select comma-joined) plus
 * annotations.
 */
import { Type, type Static } from "typebox";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  boundTheme,
  clampLines,
  FRAME_GLYPHS,
  frameCard,
  mountBoard,
  padTo,
  rule,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); values deep-imported.
import { type ReviewRow, reviewPane, type TabPane, Tabs } from "../../core/tui/tabs.ts";

/** Square frame glyphs for the preview box, from the one core home. */
const SQ = FRAME_GLYPHS.square;

// ── input schema ─────────────────────────────────────────────────────────────

const optionSchema = Type.Object({
  label: Type.String({
    description:
      "Option label, 1-5 words. To recommend it set `recommended: true` (a legacy " +
      "' (Recommended)' label suffix is still honoured for back-compat).",
  }),
  description: Type.String({
    description: "One line: the trade-off or implication of choosing this option.",
  }),
  recommended: Type.Optional(
    Type.Boolean({
      description:
        "Mark this the recommended option — rendered as a distinct badge and auto-picked " +
        "when there is no interactive UI. At most one option per question.",
    }),
  ),
  preview: Type.Optional(
    Type.String({
      description:
        "Optional artifact (code, config, mockup) rendered in a monospace box beside the " +
        "options. Single-select questions only.",
    }),
  ),
});

const questionSchema = Type.Object({
  question: Type.String({
    description: "The full question text, clear and ending with '?'. Unique across questions.",
  }),
  header: Type.String({
    maxLength: 12,
    description: "Short chip label shown as a tab, max 12 chars (e.g. 'Auth method').",
  }),
  options: Type.Array(optionSchema, {
    minItems: 2,
    maxItems: 4,
    description:
      "2-4 options; labels unique within the question. Never include an 'Other' option — " +
      "a free-text Other is always added automatically.",
  }),
  multiSelect: Type.Optional(
    Type.Boolean({
      description:
        "Allow choosing several options when they are not mutually exclusive (default " +
        "false). Multi-select answers come back comma-joined.",
    }),
  ),
});

const parameters = Type.Object({
  questions: Type.Array(questionSchema, {
    minItems: 1,
    maxItems: 4,
    description: "1-4 questions to ask the user in one prompt.",
  }),
  annotations: Type.Optional(
    Type.Array(
      Type.Object({
        question: Type.String({ description: "Question text this annotation belongs to." }),
        preview: Type.Optional(Type.String()),
        notes: Type.Optional(Type.String()),
      }),
      { description: "Optional per-question annotations, echoed back in the result." },
    ),
  ),
  metadata: Type.Optional(
    Type.Object({
      source: Type.Optional(
        Type.String({ description: "Free-form analytics tag for where this prompt came from." }),
      ),
    }),
  ),
});

type AskParams = Static<typeof parameters>;
type QuestionParam = AskParams["questions"][number];

// ── domain types ─────────────────────────────────────────────────────────────

export interface AskOption {
  label: string;
  description: string;
  recommended?: boolean;
  preview?: string;
}

export interface AskQuestion {
  question: string;
  header: string;
  options: AskOption[];
  multiSelect: boolean;
}

export type AskOutcome =
  | { cancelled: true }
  | { cancelled: false; answers: Record<string, string>; notes: Record<string, string> };

/** Legacy convention: a ' (Recommended)' label suffix, still parsed for back-compat. */
const RECOMMENDED_RE = /\(recommended\)\s*$/i;

function toSpec(q: QuestionParam): AskQuestion {
  return {
    question: q.question,
    header: q.header,
    multiSelect: q.multiSelect === true,
    options: q.options.map((o) => {
      const recommended = o.recommended === true || RECOMMENDED_RE.test(o.label);
      // Strip the legacy suffix — it becomes a rendered badge, never label text.
      const label = o.label.replace(RECOMMENDED_RE, "").trimEnd();
      return {
        label,
        description: o.description,
        recommended,
        ...(o.preview !== undefined ? { preview: o.preview } : {}),
      };
    }),
  };
}

// ── validation (defense beyond the Typebox schema) ───────────────────────────

export function validateAsk(questions: readonly AskQuestion[]): string | undefined {
  if (questions.length < 1 || questions.length > 4) return "ask_user needs 1-4 questions";
  const texts = new Set<string>();
  for (const q of questions) {
    if (texts.has(q.question)) return `duplicate question text: "${q.question}"`;
    texts.add(q.question);
    if (q.header.trim() === "") return `header must not be empty (question "${q.question}")`;
    if (q.header.length > 12) return `header "${q.header}" is over 12 characters`;
    if (q.options.length < 2 || q.options.length > 4) {
      return `question "${q.question}" needs 2-4 options`;
    }
    const labels = new Set<string>();
    let recommended = 0;
    for (const option of q.options) {
      const label = option.label.trim();
      if (labels.has(label)) {
        return `duplicate option label "${label}" in question "${q.question}"`;
      }
      labels.add(label);
      if (label.toLowerCase() === "other") {
        return `never list an "Other" option — one is added automatically (question "${q.question}")`;
      }
      if (option.recommended) recommended += 1;
      if (option.preview !== undefined && q.multiSelect) {
        return `preview is single-select only — question "${q.question}" is multiSelect`;
      }
    }
    if (recommended > 1) {
      return `only one option can be recommended (question "${q.question}")`;
    }
  }
  return undefined;
}

// ── key parsing (legacy escape codes + Kitty CSI-u, no pi-tui runtime dep) ──

export type AskKey =
  | {
      kind:
        | "up"
        | "down"
        | "left"
        | "right"
        | "tab"
        | "shiftTab"
        | "enter"
        | "space"
        | "escape"
        | "backspace";
    }
  | { kind: "text"; text: string };

const ESC = "\u001b";
const DEL = "\u007f";

const LEGACY_KEYS = new Map<string, AskKey>([
  ["\r", { kind: "enter" }],
  ["\n", { kind: "enter" }],
  ["\t", { kind: "tab" }],
  [`${ESC}[Z`, { kind: "shiftTab" }],
  [DEL, { kind: "backspace" }],
  ["\b", { kind: "backspace" }],
  [ESC, { kind: "escape" }],
  [`${ESC}[A`, { kind: "up" }],
  [`${ESC}[B`, { kind: "down" }],
  // SS3 / application-cursor-key form (DECCKM) — some terminals send arrows this way.
  [`${ESC}OA`, { kind: "up" }],
  [`${ESC}OB`, { kind: "down" }],
  [`${ESC}OC`, { kind: "right" }],
  [`${ESC}OD`, { kind: "left" }],
  [" ", { kind: "space" }],
]);

/** Parse one raw terminal input chunk into the small key alphabet the overlay uses. */
export function keyOf(data: string): AskKey | undefined {
  const legacy = LEGACY_KEYS.get(data);
  if (legacy !== undefined) return legacy;

  if (data.startsWith(`${ESC}[`)) {
    const body = data.slice(2);
    // Kitty CSI-u: <code>[:alternates][;<mods>[:event]]u
    if (body.endsWith("u")) {
      const match = /^(\d+)(?::[\d:]*)?(?:;(\d+)(?::[\d:]*)?)?$/.exec(body.slice(0, -1));
      if (match?.[1] === undefined) return undefined;
      const code = Number(match[1]);
      const mods = match[2] === undefined ? 0 : Number(match[2]) - 1;
      const shift = (mods & 1) !== 0;
      const ctrlOrAlt = (mods & 6) !== 0;
      if (code === 13) return { kind: "enter" };
      if (code === 9) return { kind: shift ? "shiftTab" : "tab" };
      if (code === 27) return { kind: "escape" };
      if (code === 127) return { kind: "backspace" };
      if (code === 32) return { kind: "space" };
      if (!ctrlOrAlt && code > 32) return { kind: "text", text: String.fromCodePoint(code) };
      return undefined;
    }
    // Arrows: CSI A..D, or CSI 1;<mods>[:<event>] A..D. Pi runs the Kitty
    // keyboard protocol with "report event types" on, so an unmodified press
    // arrives as `1;1A` or `1;1:1A` — the `:<event>` field the plain form omits.
    // Modifiers/events are ignored here (release events are filtered upstream);
    // only the direction letter matters.
    const arrow = /^(?:1;\d+(?::\d+)?)?([ABCD])$/.exec(body);
    if (arrow?.[1] !== undefined) {
      switch (arrow[1]) {
        case "A":
          return { kind: "up" };
        case "B":
          return { kind: "down" };
        case "C":
          return { kind: "right" };
        case "D":
          return { kind: "left" };
      }
    }
    return undefined;
  }

  if (data.includes(ESC)) return undefined;
  // Printable text: a single keypress or a paste (feeds the "Other" editor).
  if (data.length > 0 && ![...data].some((ch) => ch < " " || ch === DEL)) {
    return { kind: "text", text: data };
  }
  return undefined;
}

// ── prompt state machine (pure, exported for tests) ─────────────────────────

export interface QuestionState {
  /** 0..options.length — options.length is the synthetic "Other" row. */
  cursor: number;
  selected: Set<number>;
  otherText?: string;
  answered: boolean;
}

export interface AskState {
  active: number;
  editing: boolean;
  buffer: string;
  qs: QuestionState[];
}

export type AskEffect = "submit" | "cancel" | undefined;

export function createState(questions: readonly AskQuestion[]): AskState {
  return {
    active: 0,
    editing: false,
    buffer: "",
    qs: questions.map(() => ({ cursor: 0, selected: new Set<number>(), answered: false })),
  };
}

function refreshAnswered(qs: QuestionState): void {
  qs.answered = qs.selected.size > 0;
}

function toggleIndex(qs: QuestionState, index: number): void {
  if (qs.selected.has(index)) qs.selected.delete(index);
  else qs.selected.add(index);
}

function openEditor(state: AskState, qs: QuestionState): void {
  state.editing = true;
  state.buffer = qs.otherText ?? "";
}

/**
 * Move to the next unanswered question; once all are answered land on the
 * review tab (multi-question) or submit outright (a lone question has no tab).
 */
function advanceOrSubmit(state: AskState, questionCount: number): AskEffect {
  const next = state.qs.findIndex((qs) => !qs.answered);
  if (next !== -1) {
    state.active = next;
    return undefined;
  }
  if (questionCount > 1) {
    state.active = questionCount; // the review/submit tab
    return undefined;
  }
  return "submit";
}

function commitOther(
  state: AskState,
  q: AskQuestion,
  qs: QuestionState,
  otherIndex: number,
  questionCount: number,
): AskEffect {
  state.editing = false;
  const text = state.buffer.trim();
  state.buffer = "";
  if (text === "") {
    qs.selected.delete(otherIndex);
    delete qs.otherText;
    refreshAnswered(qs);
    return undefined;
  }
  qs.otherText = text;
  if (q.multiSelect) {
    qs.selected.add(otherIndex);
    refreshAnswered(qs);
    return undefined;
  }
  qs.selected = new Set([otherIndex]);
  refreshAnswered(qs);
  return advanceOrSubmit(state, questionCount);
}

/**
 * Apply one key to the prompt state. Keys: Tab/Shift+Tab or ←/→ move between
 * questions, ↑/↓ move the cursor, Space toggles (multi) or selects (single),
 * Return confirms the active question (submitting once all are answered),
 * the "Other" row opens a free-text field, Escape cancels.
 */
export function handleKey(
  questions: readonly AskQuestion[],
  state: AskState,
  key: AskKey,
): AskEffect {
  // A review/submit tab trails the questions only when there is more than one.
  const reviewIndex = questions.length;
  const tabCount = questions.length > 1 ? questions.length + 1 : questions.length;

  if (questions.length > 1 && state.active === reviewIndex) {
    switch (key.kind) {
      case "tab":
      case "right":
        state.active = (state.active + 1) % tabCount;
        return undefined;
      case "shiftTab":
      case "left":
        state.active = (state.active + tabCount - 1) % tabCount;
        return undefined;
      case "escape":
        return "cancel";
      case "enter":
        return state.qs.every((qs) => qs.answered) ? "submit" : undefined;
      default:
        return undefined;
    }
  }

  const q = questions[state.active];
  const qs = state.qs[state.active];
  if (q === undefined || qs === undefined) return undefined;
  const otherIndex = q.options.length;

  if (state.editing) {
    if (key.kind === "text") {
      state.buffer += key.text;
      return undefined;
    }
    if (key.kind === "space") {
      state.buffer += " ";
      return undefined;
    }
    if (key.kind === "backspace") {
      state.buffer = state.buffer.slice(0, -1);
      return undefined;
    }
    if (key.kind === "escape") {
      state.editing = false;
      state.buffer = "";
      return undefined;
    }
    if (key.kind === "enter") return commitOther(state, q, qs, otherIndex, questions.length);
    return undefined;
  }

  switch (key.kind) {
    case "up":
      qs.cursor = Math.max(0, qs.cursor - 1);
      return undefined;
    case "down":
      qs.cursor = Math.min(otherIndex, qs.cursor + 1);
      return undefined;
    case "tab":
    case "right":
      state.active = (state.active + 1) % tabCount;
      return undefined;
    case "shiftTab":
    case "left":
      state.active = (state.active + tabCount - 1) % tabCount;
      return undefined;
    case "escape":
      return "cancel";
    case "space": {
      if (qs.cursor === otherIndex) {
        openEditor(state, qs);
        return undefined;
      }
      if (q.multiSelect) toggleIndex(qs, qs.cursor);
      else qs.selected = new Set([qs.cursor]);
      refreshAnswered(qs);
      return undefined;
    }
    case "enter": {
      if (qs.cursor === otherIndex) {
        openEditor(state, qs);
        return undefined;
      }
      if (q.multiSelect) {
        if (qs.selected.size === 0) toggleIndex(qs, qs.cursor);
      } else {
        qs.selected = new Set([qs.cursor]);
      }
      refreshAnswered(qs);
      return qs.answered ? advanceOrSubmit(state, questions.length) : undefined;
    }
    case "backspace":
      return undefined;
    case "text":
      return undefined;
  }
}

export interface AskAnswers {
  answers: Record<string, string>;
  notes: Record<string, string>;
}

/** Collect the answers map (multi-select comma-joined) and the user's Other notes. */
export function answersFrom(questions: readonly AskQuestion[], state: AskState): AskAnswers {
  const answers: Record<string, string> = {};
  const notes: Record<string, string> = {};
  questions.forEach((q, i) => {
    const qs = state.qs[i];
    if (qs === undefined) return;
    const otherIndex = q.options.length;
    const parts: string[] = [];
    for (const index of [...qs.selected].toSorted((a, b) => a - b)) {
      if (index === otherIndex) {
        if (qs.otherText !== undefined) parts.push(qs.otherText);
      } else {
        const option = q.options[index];
        if (option !== undefined) parts.push(option.label);
      }
    }
    answers[q.question] = parts.join(", ");
    if (qs.selected.has(otherIndex) && qs.otherText !== undefined) {
      notes[q.question] = qs.otherText;
    }
  });
  return { answers, notes };
}

// ── rendering (pure, themed via a fake-able Theme slice) ────────────────────

/** The slice of Pi's Theme the renderer needs (fake-able in tests). */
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

/** How many preview lines the side box shows before truncating. */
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

/** The review/submit tab body: every question with its chosen answer, in a card. */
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
    valid: state.qs[i]?.answered === true,
  }));
  const w = Math.max(24, width);
  const body = reviewPane(rows, style.fg)(Math.max(1, w - 4));
  const allOk = state.qs.every((qs) => qs.answered);
  const hint = allOk
    ? "enter: submit · q/esc: cancel"
    : "answer every question, then submit · q/esc: cancel";
  return frameCard(style.bold("Review"), body, hint, w, style.fg);
}

/** One question's tab body: the wrapped question text plus its option/preview rows. */
function renderQuestionBody(
  questions: readonly AskQuestion[],
  state: AskState,
  index: number,
  width: number,
  style: AskStyle,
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
  const pushRow = (
    row: number,
    label: string,
    description: string | undefined,
    recommended?: boolean,
  ): void => {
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

  return lines;
}

/**
 * The context-sensitive key legend, drawn on the centered frame's bottom
 * rule: editing the inline Other field, the normal navigation legend, or —
 * on the review tab, whose framed card already carries its own submit footer —
 * blank, so the frame draws a plain rule rather than a duplicate hint.
 */
export function askLegend(state: AskState, questionCount: number): string {
  if (state.editing) return "enter save · q/esc discard";
  const onReview = questionCount > 1 && state.active === questionCount;
  if (onReview) return "";
  return "↑↓ move · ←→/tab question · space toggle · enter select · q/esc cancel";
}

/**
 * Pure overlay renderer: questions + state → themed lines. The tab strip, the
 * per-question/review body switch, and the review pane are composed by core
 * `Tabs` (generalised from this prompt); ask keeps its own state
 * machine (`handleKey`) as the navigation source of truth and only mirrors the
 * active index onto the component for rendering.
 *
 * `framed` — set when the prompt is mounted inside the centered-overlay frame
 * (the live path): the frame draws the key legend on its bottom rule
 * ({@link askLegend}), so the in-body hint is suppressed to avoid a duplicate.
 * Unframed (tests / a degraded mount) the context-sensitive hint is appended
 * here so the surface still teaches itself.
 */
export function renderAsk(
  questions: readonly AskQuestion[],
  state: AskState,
  width: number,
  style: AskStyle,
  framed = false,
): string[] {
  const w = Math.max(24, width);
  const panes: TabPane[] = questions.map((question, i) => ({
    label: question.header,
    valid: state.qs[i]?.answered === true,
    body: (bw: number): string[] => renderQuestionBody(questions, state, i, bw, style),
  }));
  const showReview = questions.length > 1;
  const tabs = new Tabs(panes, {
    fg: style.fg,
    bold: style.bold,
    showLegend: false,
    ...(showReview
      ? { review: (bw: number): string[] => renderReviewBody(questions, state, bw, style) }
      : {}),
  });
  tabs.setActive(state.active);
  const lines = tabs.render(w);

  if (!framed) {
    const onReview = showReview && state.active === questions.length;
    if (!onReview) {
      const hint = state.editing
        ? "enter save · q/esc discard"
        : "↑↓ move · ←→/tab question · space toggle · enter select · q/esc cancel";
      lines.push("", style.fg("dim", hint));
    }
  }
  return lines;
}

// ── overlay component ────────────────────────────────────────────────────────

export interface AskComponent {
  render(width: number): string[];
  handleInput(data: string): void;
  invalidate(): void;
}

/**
 * Build the board Component over a caller-owned `state` (hoisted so the centered
 * frame's legend closure reads the same live state); `finish` fires once on
 * submit or cancel. The prompt always renders `framed` — it is mounted inside
 * the centered-overlay frame, which draws the key legend on its bottom rule. The
 * host re-renders after every `handleInput`, so no explicit render request is
 * needed.
 */
export function buildAskComponent(
  questions: readonly AskQuestion[],
  state: AskState,
  style: AskStyle,
  finish: (outcome: AskOutcome) => void,
): AskComponent {
  return {
    render: (width: number): string[] =>
      clampLines(renderAsk(questions, state, width, style, true), width),
    handleInput: (data: string): void => {
      const key = keyOf(data);
      if (key === undefined) return;
      const effect = handleKey(questions, state, key);
      if (effect === "submit") finish({ cancelled: false, ...answersFrom(questions, state) });
      else if (effect === "cancel") finish({ cancelled: true });
    },
    invalidate: (): void => {},
  };
}

function runBoard(
  ctx: ExtensionContext,
  questions: readonly AskQuestion[],
  signal: AbortSignal | undefined,
): Promise<AskOutcome> {
  // Centered floating overlay: a titled framed card over the
  // undisturbed transcript, more room than the anchored strip for the question
  // options and the review pane. `mountBoard` feature-detects the host's
  // centered-overlay support and degrades to an anchored mount on version drift.
  // `state` is hoisted here so the frame's legend closure and the component
  // render the same live state (context-sensitive: editing vs navigating).
  const state = createState(questions);
  return mountBoard<AskOutcome>(
    ctx,
    (done) => {
      let finished = false;
      const finish = (outcome: AskOutcome): void => {
        if (finished) return;
        finished = true;
        done(outcome);
      };
      const onAbort = (): void => {
        finish({ cancelled: true });
      };
      signal?.addEventListener("abort", onAbort);
      // Bind the theme's methods before handing them to core components: a core
      // component calls `fg(role, text)` BARE (e.g. renderSpans inside Tabs), so
      // an unbound `theme.fg` would lose `this` and crash on `this.fgColors`.
      const component = buildAskComponent(questions, state, boundTheme(ctx.ui.theme), finish);
      const board: AskComponent & { dispose(): void } = {
        ...component,
        dispose: (): void => {
          signal?.removeEventListener("abort", onAbort);
        },
      };
      return board;
    },
    {
      height: "centered",
      title: "questions",
      legend: () => [askLegend(state, questions.length)],
    },
  );
}

// ── dialog fallback (hasUI but not the TUI, e.g. RPC mode) ───────────────────

const OTHER_ROW = "Other…";
const DONE_ROW = " Done";
const MAX_ROUNDS = 50;

type DialogUi = Pick<ExtensionUIContext, "select" | "input">;

interface DialogAnswer {
  answer: string;
  note?: string;
}

async function singleDialog(q: AskQuestion, ui: DialogUi): Promise<DialogAnswer | undefined> {
  const rows = q.options.map((o) => `${o.label} — ${o.description}`);
  const title = `${q.header} — ${q.question}`;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const pick = await ui.select(title, [...rows, OTHER_ROW]);
    if (pick === undefined) return undefined;
    if (pick === OTHER_ROW) {
      const text = await ui.input(`Other — ${q.question}`);
      if (text === undefined) return undefined;
      const trimmed = text.trim();
      if (trimmed === "") continue;
      return { answer: trimmed, note: trimmed };
    }
    const option = q.options[rows.indexOf(pick)];
    if (option !== undefined) return { answer: option.label };
  }
  return undefined;
}

async function multiDialog(q: AskQuestion, ui: DialogUi): Promise<DialogAnswer | undefined> {
  const chosen = new Set<number>();
  let otherText: string | undefined;
  const title = `${q.header} — ${q.question} (choose several)`;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const rows = q.options.map(
      (o, i) => `${chosen.has(i) ? "[x]" : "[ ]"} ${o.label} — ${o.description}`,
    );
    const otherRow = otherText === undefined ? `[ ] ${OTHER_ROW}` : `[x] Other: ${otherText}`;
    const pick = await ui.select(title, [...rows, otherRow, DONE_ROW]);
    if (pick === undefined) return undefined;
    if (pick === DONE_ROW) {
      if (chosen.size === 0 && otherText === undefined) continue;
      break;
    }
    if (pick === otherRow) {
      const text = await ui.input(`Other — ${q.question}`);
      if (text === undefined) return undefined;
      const trimmed = text.trim();
      otherText = trimmed === "" ? undefined : trimmed;
      continue;
    }
    const index = rows.indexOf(pick);
    if (index >= 0) {
      if (chosen.has(index)) chosen.delete(index);
      else chosen.add(index);
    }
  }
  const parts = [...chosen]
    .toSorted((a, b) => a - b)
    .map((i) => q.options[i]?.label)
    .filter((label): label is string => label !== undefined);
  if (otherText !== undefined) parts.push(otherText);
  if (parts.length === 0) return undefined;
  return {
    answer: parts.join(", "),
    ...(otherText !== undefined ? { note: otherText } : {}),
  };
}

async function dialogFlow(questions: readonly AskQuestion[], ui: DialogUi): Promise<AskOutcome> {
  const answers: Record<string, string> = {};
  const notes: Record<string, string> = {};
  for (const q of questions) {
    const result = q.multiSelect ? await multiDialog(q, ui) : await singleDialog(q, ui);
    if (result === undefined) return { cancelled: true };
    answers[q.question] = result.answer;
    if (result.note !== undefined) notes[q.question] = result.note;
  }
  return { cancelled: false, answers, notes };
}

// ── headless degrade: default to each question's first (recommended) option ──

function headlessOutcome(questions: readonly AskQuestion[]): AskOutcome {
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const pick = q.options.find((o) => o.recommended) ?? q.options[0];
    answers[q.question] = pick === undefined ? "" : pick.label;
  }
  return { cancelled: false, answers, notes: {} };
}

// ── tool result assembly ─────────────────────────────────────────────────────

type Via = "overlay" | "dialogs" | "headless-default";

export interface AskDetails {
  via: Via;
  answers: Record<string, string>;
  annotations: Record<string, { notes?: string; preview?: string }>;
  source?: string;
}

interface ToolText {
  content: Array<{ type: "text"; text: string }>;
  details: AskDetails | undefined;
  isError?: boolean;
}

function fail(message: string): ToolText {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function buildAnnotations(
  input: AskParams["annotations"],
  notes: Record<string, string>,
): Record<string, { notes?: string; preview?: string }> {
  const out: Record<string, { notes?: string; preview?: string }> = {};
  for (const annotation of input ?? []) {
    out[annotation.question] = {
      ...(annotation.preview !== undefined ? { preview: annotation.preview } : {}),
      ...(annotation.notes !== undefined ? { notes: annotation.notes } : {}),
    };
  }
  for (const [question, note] of Object.entries(notes)) {
    out[question] = { ...out[question], notes: note };
  }
  return out;
}

function summarize(
  questions: readonly AskQuestion[],
  answers: Record<string, string>,
  via: Via,
): string {
  const head =
    via === "headless-default"
      ? "No interactive UI — auto-selected the recommended option for each question.\n\n"
      : "User answered:\n\n";
  const blocks = questions.map((q) => `Q: ${q.question}\nA: ${answers[q.question] ?? ""}`);
  return head + blocks.join("\n\n");
}

// ── extension wiring ─────────────────────────────────────────────────────────

export default function jardopiAsk(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "ask_user",
    label: "Ask User",
    description:
      "Ask the user 1-4 structured questions in one interactive prompt and get their answers " +
      "back. Use when a decision genuinely needs the user (trade-offs, preferences, ambiguous " +
      "requirements) — not for things you can decide yourself. Per question: a short header " +
      "chip (max 12 chars), the full question text ending in '?', and 2-4 options each with a " +
      "label (1-5 words) and a one-line description of the trade-off. Question texts and " +
      "option labels must be unique. To recommend an option set its `recommended` flag (shown " +
      "as a badge, at most one per question); it need not be first. Never include an 'Other' " +
      "option — a free-text Other is always added automatically. Set multiSelect:true when " +
      "several options can apply " +
      "(answers come back comma-joined). An option may carry a `preview` (code/config/mockup) " +
      "rendered side-by-side for comparison — single-select questions only. Returns an " +
      "`answers` map keyed by question text, plus annotations with any free-text the user " +
      "typed. Without an interactive UI the first option of each question is auto-selected " +
      "and the result says so.",
    parameters,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const questions = params.questions.map(toSpec);
      const problem = validateAsk(questions);
      if (problem !== undefined) return fail(problem);

      let via: Via;
      let outcome: AskOutcome;
      if (!ctx.hasUI) {
        via = "headless-default";
        outcome = headlessOutcome(questions);
      } else if (ctx.mode === "tui") {
        via = "overlay";
        outcome = await runBoard(ctx, questions, signal);
      } else {
        via = "dialogs";
        outcome = await dialogFlow(questions, ctx.ui);
      }

      if (outcome.cancelled) {
        return fail("The user dismissed the questions without answering.");
      }
      const details: AskDetails = {
        via,
        answers: outcome.answers,
        annotations: buildAnnotations(params.annotations, outcome.notes),
        ...(params.metadata?.source !== undefined ? { source: params.metadata.source } : {}),
      };
      return {
        content: [{ type: "text", text: summarize(questions, outcome.answers, via) }],
        details,
      };
    },
  });
}
