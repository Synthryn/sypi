import { appendNoteMessage } from "../context/request-conversation.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

let enabled = true;

/** Whether a turn that stops early is nudged to go on. Set once at start. */
export function configureRecover(input: { readonly autoRecover: boolean }): void {
  enabled = input.autoRecover;
}

const MAX_NUDGES = 2;

/** Nudges sent per turn, one count per admission. */
const nudges = new WeakMap<object, number>();

/** What the turn ends with when the model stayed silent through every nudge. */
export const STOPPED_ASK =
  "The model sent an empty reply and did not continue after 2 nudges. Tell it how to go on, or send your message again.";

/**
 * Whether a failed response was cut off while it streamed before any text arrived, so all that may
 * have been lost is a tool call. A cut after text is a partial answer the failure path reports as
 * an unknown outcome; it is not nudged.
 */
export function cutWhileStreaming(response: object | undefined): boolean {
  if (response === undefined || !("error" in response)) return false;
  if ("text" in response && typeof response.text === "string" && response.text.trim() !== "")
    return false;
  const { error } = response;
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    error.kind === "transport" &&
    "phase" in error &&
    error.phase === "stream"
  );
}

/**
 * Nudges the model to carry on after an empty reply or a stream cut mid-reply. "nudged" means the
 * loop should make another request; "exhausted" means two nudges did not help, so the person is
 * asked; "off" means the setting is off.
 */
export async function nudgeStoppedTurn(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly roundNumber: number;
  /** A cut request is still open in the journal; this closes it as failed. */
  readonly cutRequestId?: string;
  /** The host dropped the reply for lack of capacity; the closed request is asked again. */
  readonly hostBusy?: boolean;
}): Promise<"nudged" | "exhausted" | "off"> {
  const { admitted, journal } = input;
  if (!enabled) return "off";
  const sent = nudges.get(admitted.admission) ?? 0;
  if (sent >= MAX_NUDGES) return "exhausted";
  nudges.set(admitted.admission, sent + 1);
  if (input.cutRequestId !== undefined)
    await journal.recordResult(admitted.admission.scope, input.cutRequestId, "failed");
  await appendNoteMessage(
    journal,
    admitted,
    `${input.roundNumber}-stopped`,
    input.hostBusy === true
      ? "[Your last reply was cut off because the provider ran out of capacity, and a tool call in it may have been lost] Carry on from where you were, and repeat the tool call if you still need it."
      : input.cutRequestId === undefined
        ? "[Your last reply was empty] Carry on with the task: call the next tool, or give your answer."
        : "[Your last reply was cut off before it finished, and a tool call in it may have been lost] Carry on from where you were, and repeat the tool call if you still need it.",
  );
  return "nudged";
}

/** Nudges a turn whose reply was cut while it streamed; true when the loop goes on. */
export async function nudgeCutStream(
  round: { readonly reason?: string; readonly response?: object },
  input: {
    readonly admitted: AdmittedSubmission;
    readonly journal: OpenJournal;
    readonly roundNumber: number;
    readonly requestId: string;
  },
): Promise<boolean> {
  if (round.reason !== "provider-outcome" || !cutWhileStreaming(round.response)) return false;
  const { requestId, ...rest } = input;
  return (await nudgeStoppedTurn({ ...rest, cutRequestId: requestId })) === "nudged";
}
