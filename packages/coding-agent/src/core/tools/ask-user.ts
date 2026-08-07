import { Type, type Static } from "typebox";
import type {
  ExtensionContext,
  ExtensionUIContext,
  ExtensionUIDialogOptions,
  ToolDefinition,
} from "../extensions/types.ts";
import type { InteractiveToolRegistration } from "../interactive-tool-host.ts";

const optionSchema = Type.Object({
  label: Type.String({
    description: "Option label, 1-5 words. Set recommended: true to recommend it.",
  }),
  description: Type.String({ description: "One line describing the option trade-off." }),
  recommended: Type.Optional(
    Type.Boolean({
      description: "Show and auto-select this option when interactive UI is unavailable.",
    }),
  ),
  preview: Type.Optional(
    Type.String({ description: "Optional single-select comparison artifact." }),
  ),
});

const questionSchema = Type.Object({
  question: Type.String({ description: "The full, unique question text ending in '?'." }),
  header: Type.String({
    maxLength: 12,
    description: "Short question label, at most 12 characters.",
  }),
  options: Type.Array(optionSchema, {
    minItems: 2,
    maxItems: 4,
    description: "2-4 uniquely labelled options; do not include Other.",
  }),
  multiSelect: Type.Optional(
    Type.Boolean({ description: "Allow several options; answers are comma-joined." }),
  ),
});

export const askUserParameters = Type.Object({
  questions: Type.Array(questionSchema, {
    minItems: 1,
    maxItems: 4,
    description: "1-4 structured questions.",
  }),
  annotations: Type.Optional(
    Type.Array(
      Type.Object({
        question: Type.String({ description: "Question text this annotation belongs to." }),
        preview: Type.Optional(Type.String()),
        notes: Type.Optional(Type.String()),
      }),
    ),
  ),
  metadata: Type.Optional(
    Type.Object({ source: Type.Optional(Type.String({ description: "Optional source tag." })) }),
  ),
});

export type AskUserParams = Static<typeof askUserParameters>;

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

export interface AskDetails {
  via: "overlay" | "dialogs" | "headless-default";
  answers: Record<string, string>;
  annotations: Record<string, { notes?: string; preview?: string }>;
  source?: string;
}

type AskToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: AskDetails | undefined;
  isError?: boolean;
};

type DialogUi = Pick<ExtensionUIContext, "select" | "input">;

function isCancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function dialogOptions(signal: AbortSignal | undefined): ExtensionUIDialogOptions {
  return signal === undefined ? {} : { signal };
}

export interface AskUserToolOptions {
  runOverlay: (
    ctx: ExtensionContext,
    questions: readonly AskQuestion[],
    signal: AbortSignal,
  ) => Promise<AskOutcome>;
}

/** The host supplies the concrete overlay while core retains the tool contract. */
export interface AskUserToolAdapter extends AskUserToolOptions {}

export interface AskUserToolAdapterOptions {
  readonly transactions: Pick<InteractiveToolRegistration, "run">;
  runOverlay(
    ctx: ExtensionContext,
    questions: readonly AskQuestion[],
    signal: AbortSignal,
  ): Promise<AskOutcome>;
}

/** Bind a host overlay to the package transaction boundary for one ask operation. */
export function createAskUserToolAdapter(options: AskUserToolAdapterOptions): AskUserToolAdapter {
  return {
    runOverlay: (ctx, questions, signal) =>
      options.transactions.run(
        "ask_user",
        (transactionSignal) => options.runOverlay(ctx, questions, transactionSignal),
        signal,
      ),
  };
}

const recommendedSuffix = /\(recommended\)\s*$/i;
const otherRow = "Other…";
const doneRow = " Done";
const maxRounds = 50;

export function normalizeAskQuestion(question: AskUserParams["questions"][number]): AskQuestion {
  return {
    question: question.question,
    header: question.header,
    multiSelect: question.multiSelect === true,
    options: question.options.map((option) => {
      const label = option.label.replace(recommendedSuffix, "").trimEnd();
      return {
        label,
        description: option.description,
        recommended: option.recommended === true || recommendedSuffix.test(option.label),
        ...(option.preview === undefined ? {} : { preview: option.preview }),
      };
    }),
  };
}

export function validateAsk(questions: readonly AskQuestion[]): string | undefined {
  if (questions.length < 1 || questions.length > 4) return "ask_user needs 1-4 questions";
  const texts = new Set<string>();
  for (const question of questions) {
    if (texts.has(question.question)) return `duplicate question text: "${question.question}"`;
    texts.add(question.question);
    if (question.header.trim() === "")
      return `header must not be empty (question "${question.question}")`;
    if (question.header.length > 12) return `header "${question.header}" is over 12 characters`;
    if (question.options.length < 2 || question.options.length > 4)
      return `question "${question.question}" needs 2-4 options`;
    const labels = new Set<string>();
    let recommended = 0;
    for (const option of question.options) {
      const label = option.label.trim();
      if (labels.has(label))
        return `duplicate option label "${label}" in question "${question.question}"`;
      labels.add(label);
      if (label.toLowerCase() === "other")
        return `never list an "Other" option — one is added automatically (question "${question.question}")`;
      if (option.recommended === true) recommended += 1;
      if (option.preview !== undefined && question.multiSelect)
        return `preview is single-select only — question "${question.question}" is multiSelect`;
    }
    if (recommended > 1)
      return `only one option can be recommended (question "${question.question}")`;
  }
  return undefined;
}

function fail(message: string): AskToolResult {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function headlessOutcome(questions: readonly AskQuestion[]): AskOutcome {
  const answers: Record<string, string> = {};
  for (const question of questions)
    answers[question.question] =
      (question.options.find((option) => option.recommended) ?? question.options[0])?.label ?? "";
  return { cancelled: false, answers, notes: {} };
}

async function singleDialog(
  question: AskQuestion,
  ui: DialogUi,
  signal: AbortSignal | undefined,
): Promise<{ answer: string; note?: string } | undefined> {
  const rows = question.options.map((option) => `${option.label} — ${option.description}`);
  for (let round = 0; round < maxRounds; round += 1) {
    if (isCancelled(signal)) return undefined;
    const picked = await ui.select(
      `${question.header} — ${question.question}`,
      [...rows, otherRow],
      dialogOptions(signal),
    );
    if (isCancelled(signal)) return undefined;
    if (picked === undefined) return undefined;
    if (picked === otherRow) {
      const text = await ui.input(`Other — ${question.question}`, undefined, dialogOptions(signal));
      if (isCancelled(signal)) return undefined;
      if (text === undefined) return undefined;
      const trimmed = text.trim();
      if (trimmed !== "") return { answer: trimmed, note: trimmed };
      continue;
    }
    const option = question.options[rows.indexOf(picked)];
    if (option !== undefined) return { answer: option.label };
  }
  return undefined;
}

async function multiDialog(
  question: AskQuestion,
  ui: DialogUi,
  signal: AbortSignal | undefined,
): Promise<{ answer: string; note?: string } | undefined> {
  const selected = new Set<number>();
  let other: string | undefined;
  for (let round = 0; round < maxRounds; round += 1) {
    if (isCancelled(signal)) return undefined;
    const rows = question.options.map(
      (option, index) =>
        `${selected.has(index) ? "[x]" : "[ ]"} ${option.label} — ${option.description}`,
    );
    const otherChoice = other === undefined ? `[ ] ${otherRow}` : `[x] Other: ${other}`;
    const picked = await ui.select(
      `${question.header} — ${question.question} (choose several)`,
      [...rows, otherChoice, doneRow],
      dialogOptions(signal),
    );
    if (isCancelled(signal)) return undefined;
    if (picked === undefined) return undefined;
    if (picked === doneRow) {
      if (selected.size > 0 || other !== undefined) break;
      continue;
    }
    if (picked === otherChoice) {
      const text = await ui.input(`Other — ${question.question}`, undefined, dialogOptions(signal));
      if (isCancelled(signal)) return undefined;
      if (text === undefined) return undefined;
      other = text.trim() || undefined;
      continue;
    }
    const index = rows.indexOf(picked);
    if (index >= 0) {
      if (selected.has(index)) selected.delete(index);
      else selected.add(index);
    }
  }
  const indexes = [...selected];
  indexes.sort((left, right) => left - right);
  const parts = indexes
    .map((index) => question.options[index]?.label)
    .filter((label): label is string => label !== undefined);
  if (other !== undefined) parts.push(other);
  return parts.length === 0
    ? undefined
    : { answer: parts.join(", "), ...(other === undefined ? {} : { note: other }) };
}

async function dialogOutcome(
  questions: readonly AskQuestion[],
  ui: DialogUi,
  signal: AbortSignal | undefined,
): Promise<AskOutcome> {
  const answers: Record<string, string> = {};
  const notes: Record<string, string> = {};
  for (const question of questions) {
    const result = await (question.multiSelect
      ? multiDialog(question, ui, signal)
      : singleDialog(question, ui, signal));
    if (result === undefined) return { cancelled: true };
    answers[question.question] = result.answer;
    if (result.note !== undefined) notes[question.question] = result.note;
  }
  return { cancelled: false, answers, notes };
}

function summarize(
  questions: readonly AskQuestion[],
  answers: Record<string, string>,
  via: AskDetails["via"],
): string {
  const prefix =
    via === "headless-default"
      ? "No interactive UI — auto-selected the recommended option for each question.\n\n"
      : "User answered:\n\n";
  return (
    prefix +
    questions
      .map((question) => `Q: ${question.question}\nA: ${answers[question.question] ?? ""}`)
      .join("\n\n")
  );
}

function annotations(
  input: AskUserParams["annotations"],
  notes: Record<string, string>,
): AskDetails["annotations"] {
  const result: AskDetails["annotations"] = {};
  for (const annotation of input ?? [])
    result[annotation.question] = {
      ...(annotation.preview === undefined ? {} : { preview: annotation.preview }),
      ...(annotation.notes === undefined ? {} : { notes: annotation.notes }),
    };
  for (const [question, note] of Object.entries(notes))
    result[question] = { ...result[question], notes: note };
  return result;
}

export function createAskUserToolDefinition(
  options: AskUserToolOptions,
): ToolDefinition<typeof askUserParameters, AskDetails | undefined> {
  return {
    name: "ask_user",
    label: "Ask User",
    description:
      "Ask the user 1-4 structured questions in one interactive prompt and get their answers back. Use when a decision genuinely needs the user. Never include an Other option; it is supplied automatically.",
    parameters: askUserParameters,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<AskToolResult> {
      const questions = params.questions.map(normalizeAskQuestion);
      const problem = validateAsk(questions);
      if (problem !== undefined) return fail(problem);
      if (isCancelled(signal)) return fail("ask_user request cancelled");
      const via: AskDetails["via"] = !ctx.hasUI
        ? "headless-default"
        : ctx.mode === "tui"
          ? "overlay"
          : "dialogs";
      const outcome =
        via === "headless-default"
          ? headlessOutcome(questions)
          : via === "dialogs"
            ? await dialogOutcome(questions, ctx.ui, signal)
            : await options.runOverlay(ctx, questions, signal ?? new AbortController().signal);
      if (isCancelled(signal)) return fail("ask_user request cancelled");
      if (outcome.cancelled) return fail("The user dismissed the questions without answering.");
      return {
        content: [{ type: "text", text: summarize(questions, outcome.answers, via) }],
        details: {
          via,
          answers: outcome.answers,
          annotations: annotations(params.annotations, outcome.notes),
          ...(params.metadata?.source === undefined ? {} : { source: params.metadata.source }),
        },
      };
    },
  };
}
