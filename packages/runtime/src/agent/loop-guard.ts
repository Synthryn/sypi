import { appendNoteMessage } from "../context/request-conversation.ts";
import { contextSettings } from "../profiles/context-settings.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { FileToolCall } from "./file-tool-prepare.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

const SETTINGS = {
  loopGuard: true,
  loopGuardReasoning: true,
  toolLoopGuard: true,
  toolLoopThreshold: 5,
  toolLoopExempt: new Set<string>(["wait"]),
};

/** What the loop guards do. Set once at start. */
export function configureLoopGuard(input: {
  readonly loopGuard?: boolean;
  readonly loopGuardReasoning?: boolean;
  readonly toolLoopGuard?: boolean;
  readonly toolLoopThreshold?: number;
  readonly toolLoopExempt?: readonly string[];
}): void {
  SETTINGS.loopGuard = input.loopGuard ?? SETTINGS.loopGuard;
  SETTINGS.loopGuardReasoning = input.loopGuardReasoning ?? SETTINGS.loopGuardReasoning;
  SETTINGS.toolLoopGuard = input.toolLoopGuard ?? SETTINGS.toolLoopGuard;
  SETTINGS.toolLoopThreshold = input.toolLoopThreshold ?? SETTINGS.toolLoopThreshold;
  if (input.toolLoopExempt) SETTINGS.toolLoopExempt = new Set(input.toolLoopExempt);
}

/** A repeating tail must span this many characters, in blocks of MIN_PERIOD to MAX_PERIOD. */
const MIN_SPAN = 400;
const MIN_PERIOD = 8;
const MAX_PERIOD = 400;
const MIN_REPEATS = 4;
/** Reasoning legitimately repeats rows (dumps, tables), so its tail must repeat longer and more often. */
const REASONING_MIN_SPAN = 1500;
const REASONING_MIN_REPEATS = 8;
const CHECK_EVERY = 64;
/** Streams stopped for repeating per turn; past it the text is let through. */
const MAX_STOPS = 3;

/** Whether the end of `text` is one block of 8 to 400 characters repeated at least `minRepeats` times in a row over `minSpan` characters. */
export function repeatsItself(text: string, minSpan = MIN_SPAN, minRepeats = MIN_REPEATS): boolean {
  const length = text.length;
  if (length < minSpan) return false;
  const last = text[length - 1];
  for (let period = MIN_PERIOD; period <= MAX_PERIOD && period * minRepeats <= length; period++) {
    if (text[length - 1 - period] !== last) continue;
    const block = text.slice(length - period);
    let count = 1;
    while ((count + 1) * period <= length && text.startsWith(block, length - (count + 1) * period))
      count++;
    if (count < minRepeats || count * period < minSpan) continue;
    if (new Set(block.replace(/\s/gu, "")).size >= 3) return true;
  }
  return false;
}

interface TurnGuardState {
  stops: number;
  /** Whether the last stopped stream was reasoning, not the reply. */
  reasoning: boolean;
  run: { key: string; count: number } | undefined;
}

const states = new WeakMap<object, TurnGuardState>();

function stateOf(admitted: AdmittedSubmission): TurnGuardState {
  let state = states.get(admitted.admission);
  if (!state) {
    state = { stops: 0, reasoning: false, run: undefined };
    states.set(admitted.admission, state);
  }
  return state;
}

export interface RoundGuard {
  readonly signal: AbortSignal | undefined;
  readonly onProgress: ((text: string) => void) | undefined;
  /** Fed the reasoning text so far, when the guard watches it. */
  readonly onReasoning: ((text: string) => void) | undefined;
  /** Whether the guard, not the person, stopped this round's stream. */
  readonly tripped: () => boolean;
}

/** Wraps one request's signal and progress so a reply that loops on itself is cut off. */
export function guardRound(
  admitted: AdmittedSubmission,
  signal: AbortSignal | undefined,
  onProgress: ((text: string) => void) | undefined,
  /** False for a request that cannot be repeated under a new id. */
  active = true,
): RoundGuard {
  if (!active || !SETTINGS.loopGuard || stateOf(admitted).stops >= MAX_STOPS)
    return { signal, onProgress, onReasoning: undefined, tripped: () => false };
  const controller = new AbortController();
  let tripped = false;
  let checked = 0;
  let checkedReasoning = 0;
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    onProgress: (text) => {
      onProgress?.(text);
      if (tripped || text.length - checked < CHECK_EVERY) return;
      checked = text.length;
      if (!repeatsItself(text)) return;
      tripped = true;
      stateOf(admitted).reasoning = false;
      controller.abort();
    },
    onReasoning: SETTINGS.loopGuardReasoning
      ? (text) => {
          // A new thinking block restarts the text, so a shorter text resets the count.
          if (text.length < checkedReasoning) checkedReasoning = 0;
          if (tripped || text.length - checkedReasoning < CHECK_EVERY) return;
          checkedReasoning = text.length;
          if (!repeatsItself(text, REASONING_MIN_SPAN, REASONING_MIN_REPEATS)) return;
          tripped = true;
          stateOf(admitted).reasoning = true;
          controller.abort();
        }
      : undefined,
    tripped: () => tripped && signal?.aborted !== true,
  };
}

const LOOP_NOTE =
  "[Your last reply was stopped because it was repeating itself, and it was dropped] Do not repeat it. Carry on with the next new step, or give your answer in a few lines.";
const REASONING_LOOP_NOTE =
  "[Your last round was stopped because your reasoning was repeating itself, and it was dropped] Do not repeat that reasoning. Decide on the next new step and take it, or give your answer in a few lines.";

/** Closes a request the guard stopped and tells the model why; the loop then makes its next request. */
export async function absorbLoopedStream(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly requestId: string;
  readonly roundNumber: number;
}): Promise<void> {
  const { admitted, journal } = input;
  const state = stateOf(admitted);
  state.stops++;
  await journal.recordResult(admitted.admission.scope, input.requestId, "cancelled");
  await appendNoteMessage(
    journal,
    admitted,
    `${input.roundNumber}-loop`,
    state.reasoning ? REASONING_LOOP_NOTE : LOOP_NOTE,
  );
}

/** The name the model calls a tool by. */
function toolName(call: FileToolCall): string {
  switch (call.kind) {
    case "mcp-tool":
      return call.binding.alias;
    case "workspace-search":
      return "workspace_search";
    case "skill-resource":
      return "read_skill_resource";
    default:
      return call.kind;
  }
}

function signature(call: FileToolCall): string {
  return JSON.stringify(call, (key, value: unknown) => {
    if (key === "callId" || key === "binding" || key === "kind") return undefined;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
  }).concat(toolName(call));
}

function repeatedCallNote(
  admitted: AdmittedSubmission,
  calls: readonly FileToolCall[],
): string | undefined {
  if (!SETTINGS.toolLoopGuard) return undefined;
  const state = stateOf(admitted);
  let note: string | undefined;
  for (const call of calls) {
    const name = toolName(call);
    if (SETTINGS.toolLoopExempt.has(name)) {
      state.run = undefined;
      continue;
    }
    const key = signature(call);
    state.run = state.run?.key === key ? { key, count: state.run.count + 1 } : { key, count: 1 };
    if (state.run.count % SETTINGS.toolLoopThreshold === 0)
      note = `[You have made the same ${name} call ${state.run.count} times in a row with the same arguments, and it will not give a different result] Change your approach, or stop and explain what is blocking you.`;
  }
  return note;
}

function softBudgetNote(admitted: AdmittedSubmission, roundNumber: number): string | undefined {
  if (admitted.admission.receipt.queue?.enqueue.child === undefined) return undefined;
  const soft = contextSettings(
    admitted.admission.profile.profile.sections.context?.values ?? {},
  ).softRequestsPerChild;
  return soft > 0 && roundNumber === soft
    ? `[You have made ${soft} model requests] Wrap up: finish what you are on, then reply with what is done and what is left.`
    : undefined;
}

/** After a round's tool results are stored: tells the model of a repeated call or a spent soft budget. */
export async function noteAfterTools(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly roundNumber: number;
  readonly calls: readonly FileToolCall[];
}): Promise<void> {
  const { admitted, journal, roundNumber } = input;
  const notes = [
    repeatedCallNote(admitted, input.calls),
    softBudgetNote(admitted, roundNumber),
  ].filter((note) => note !== undefined);
  if (notes.length > 0)
    await appendNoteMessage(journal, admitted, `${roundNumber}-tools`, notes.join("\n"));
}
