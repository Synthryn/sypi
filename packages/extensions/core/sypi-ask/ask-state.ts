import type { AskQuestion } from "@synthryn/sypi-coding-agent/extension-api";

// ── key parsing (legacy escape codes + Kitty CSI-u, no sypi-tui runtime dep) ──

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
  // SS3 / application-cursor-key form (DECCKM): some terminals send arrows this way.
  [`${ESC}OA`, { kind: "up" }],
  [`${ESC}OB`, { kind: "down" }],
  [`${ESC}OC`, { kind: "right" }],
  [`${ESC}OD`, { kind: "left" }],
  [" ", { kind: "space" }],
]);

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
    // Arrows: CSI A..D, or CSI 1;<mods>[:<event>] A..D. SyPi runs the Kitty keyboard protocol
    // with "report event types" on, so an unmodified press
    // arrives as `1;1A` or `1;1:1A`; the `:<event>` field the plain form omits.
    // Modifiers/events are ignored here (release events are filtered upstream); only the direction letter matters.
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
  if (data.length === 0) return undefined;
  for (const ch of data) if (ch < " " || ch === DEL) return undefined;
  return { kind: "text", text: data };
}

// ── prompt state machine (pure, exported for tests) ─────────────────────────

export interface QuestionState {
  /** 0..options.length (options.length is the synthetic "Other" row). */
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

export function handleKey(
  questions: readonly AskQuestion[],
  state: AskState,
  input: AskKey,
): AskEffect {
  // Browsing discards printable text, so `q` (every legend's cancel) is free there; inside the "Other" editor it stays a literal.
  const key: AskKey =
    !state.editing && input.kind === "text" && input.text === "q" ? { kind: "escape" } : input;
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
