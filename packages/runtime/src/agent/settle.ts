import { appendContinuationMessage } from "../context/request-context.ts";
import { contextSettings } from "../profiles/context-settings.ts";
import { consultSettleControllers, hasSettleControllers } from "../plugins/request-transforms.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { runToolsFor } from "./run-tools.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

/** Times each turn was kept going; one count per admission, so a retried loop cannot reset it. */
const continued = new WeakMap<object, number>();

/**
 * Called when the model has answered without asking for tools. Asks the plugins that guard the end
 * of a turn whether it may settle; when one wants more work, its instruction becomes the next user
 * message and this returns true, so the loop makes another request. Bounded per turn by the
 * profile's `maxContinuationsPerTurn`, so a plugin that always objects cannot hold a turn open.
 */
export async function continueBeforeSettle(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly requestId: string;
  readonly signal?: AbortSignal | undefined;
}): Promise<boolean> {
  const { admitted, journal, signal } = input;
  if (!hasSettleControllers(admitted) || signal?.aborted) return false;
  const limit = contextSettings(
    admitted.admission.profile.profile.sections.context?.values ?? {},
  ).maxContinuationsPerTurn;
  const done = continued.get(admitted.admission) ?? 0;
  if (done >= limit) return false;
  const next = await consultSettleControllers(admitted, input.requestId, done, signal);
  if (!next || signal?.aborted) return false;
  const tools = runToolsFor(journal);
  const mask = (text: string) => tools?.redactor.text("transcript", builtinRedact(text)) ?? text;
  await appendContinuationMessage(
    journal,
    admitted,
    done + 1,
    `[${next.source} asked you to continue before you finish]\n${mask(next.instruction)}`,
  );
  continued.set(admitted.admission, done + 1);
  tools?.onContinued?.({
    scope: admitted.admission.scope,
    profileId: admitted.admission.profileId,
    ordinal: done + 1,
    source: next.source,
    reason: mask(next.reason),
  });
  return true;
}
