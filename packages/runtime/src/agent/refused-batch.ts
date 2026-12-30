import type { OpenJournal } from "../storage/journal.ts";
import type { AdmittedSubmission, FileTurnToolResult } from "./file-turn-core.ts";
import { runToolsFor } from "./run-tools.ts";

/** Refused batches answered per turn, one count per admission. */
const refused = new WeakMap<object, number>();
const MAX_REFUSED = 3;

const WHY = {
  "malformed-call": "its arguments are not valid JSON or do not match the tool's schema",
  "unsupported-tool": "there is no tool with that name in this session",
} as const;

/**
 * One result per call of a batch that could not be prepared, so the model can correct itself instead of the
 * turn ending with calls nobody answered. No call of the batch ran: preparation comes before the first
 * effect. Each call gets a card, so the person sees that it was tried. Undefined when the turn must end: a repeated or unusable call id, or the batch after the third refused one.
 */
export function refuseBatch(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
  calls: readonly { readonly callId: string; readonly name: string }[],
  completedCallIds: ReadonlySet<string>,
  reason: "malformed-call" | "duplicate-call" | "unsupported-tool",
): readonly FileTurnToolResult[] | undefined {
  const callIds = calls.map(({ callId }) => callId);
  const count = (refused.get(admitted.admission) ?? 0) + 1;
  if (
    reason === "duplicate-call" ||
    count > MAX_REFUSED ||
    new Set(callIds).size !== callIds.length ||
    callIds.some(
      (id) => id === "" || id.length > 256 || id.includes("\0") || completedCallIds.has(id),
    )
  )
    return undefined;
  refused.set(admitted.admission, count);
  const detail =
    callIds.length === 1
      ? `Not run: ${WHY[reason]}. Correct the call and send it again.`
      : `Not run: a call in this reply could not be used (${WHY[reason]}), so none of its ${callIds.length} calls ran. Correct it and send them again.`;
  runToolsFor(journal)?.noteUnrunCalls(admitted.admission.scope, calls, detail);
  return callIds.map((callId) =>
    Object.freeze({
      callId,
      result: { status: "denied" as const, reason: "policy" as const, detail },
    }),
  );
}
