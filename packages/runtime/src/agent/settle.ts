import { appendContinuationMessage } from "../context/request-conversation.ts";
import { contextSettings } from "../profiles/context-settings.ts";
import {
  continuationAllowance,
  revokeContinuationAllowance,
} from "../plugins/continuation-allowance.ts";
import { consultSettleControllers, hasSettleControllers } from "../plugins/request-transforms.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";
import { openTodoTasks, todoSessionKey } from "../tools/todo.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { runToolsFor } from "./run-tools.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

/** Times each turn was kept going; one count per admission, so a retried loop cannot reset it. */
const continued = new WeakMap<object, number>();

/**
 * Called when the model has answered without asking for tools. Asks the plugins that guard the end
 * of a turn whether it may settle; when one wants more work, its instruction becomes the next user
 * message and this returns true, so the loop makes another request. Bounded per turn by the
 * profile's `maxContinuationsPerTurn`, so a plugin that always objects cannot hold a turn open;
 * only an allowance the person granted by running the plugin's command (see
 * continuation-allowance.ts) lifts that bound, and only for that plugin.
 */
async function continueForPlugins(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly requestId: string;
  readonly signal?: AbortSignal | undefined;
}): Promise<boolean> {
  const { admitted, journal, signal } = input;
  if (!hasSettleControllers(admitted)) return false;
  const { identity, submissionId } = admitted.admission.scope;
  if (signal?.aborted) {
    revokeContinuationAllowance(identity);
    return false;
  }
  const limit = contextSettings(
    admitted.admission.profile.profile.sections.context?.values ?? {},
  ).maxContinuationsPerTurn;
  if (limit === 0) return false;
  const done = continued.get(admitted.admission) ?? 0;
  const grant = continuationAllowance(identity, admitted.admission.profileId, submissionId);
  // Past the profile's limit only the package the person started may carry on, up to its allowance.
  const beyond = done >= limit;
  if (beyond && (!grant || done >= grant.turns)) {
    revokeContinuationAllowance(identity);
    return false;
  }
  const tools = runToolsFor(journal);
  const mask = (text: string) => tools?.redactor.text("transcript", builtinRedact(text)) ?? text;
  const todos = openTodoTasks(
    tools?.todos.read(todoSessionKey(admitted.admission.scope.identity)) ?? [],
  )
    .map((task) => mask(task).slice(0, 8192))
    .filter((task) => task.length > 0);
  const { next, skipped } = await consultSettleControllers(
    admitted,
    input.requestId,
    done,
    signal,
    todos,
  );
  for (const { source, why } of skipped)
    tools?.onSettleSkipped?.({
      scope: admitted.admission.scope,
      profileId: admitted.admission.profileId,
      source,
      why,
    });
  if (!next || signal?.aborted) {
    revokeContinuationAllowance(identity);
    return false;
  }
  if (beyond && (next.origin !== grant?.origin || next.packageId !== grant.packageId)) return false;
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

const REMINDERS = { enabled: true, max: 3 };

/** Whether to remind the model of unfinished todos, and how many times per turn. Set once at start. */
export function configureTodoReminders(input: {
  readonly todoReminders?: boolean;
  readonly todoRemindersMax?: number;
}): void {
  REMINDERS.enabled = input.todoReminders ?? REMINDERS.enabled;
  REMINDERS.max = input.todoRemindersMax ?? REMINDERS.max;
}

/** Reminders sent per turn, one count per admission. */
const reminded = new WeakMap<object, number>();

async function remindOpenTodos(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly signal?: AbortSignal | undefined;
}): Promise<boolean> {
  const { admitted, journal, signal } = input;
  if (!REMINDERS.enabled || signal?.aborted) return false;
  const tools = runToolsFor(journal);
  const open = openTodoTasks(
    tools?.todos.read(todoSessionKey(admitted.admission.scope.identity)) ?? [],
  );
  if (open.length === 0) return false;
  const limit = contextSettings(
    admitted.admission.profile.profile.sections.context?.values ?? {},
  ).maxContinuationsPerTurn;
  const done = continued.get(admitted.admission) ?? 0;
  const sent = reminded.get(admitted.admission) ?? 0;
  if (done >= limit || sent >= REMINDERS.max) return false;
  const mask = (text: string) => tools?.redactor.text("transcript", builtinRedact(text)) ?? text;
  await appendContinuationMessage(
    journal,
    admitted,
    done + 1,
    `[You stopped with ${open.length} unfinished todo${open.length === 1 ? "" : "s"}]\n${open
      .map((task) => `- ${mask(task)}`)
      .join(
        "\n",
      )}\nFinish them, or mark each one done or dropped. If you are truly finished, update the list and say so.`,
  );
  continued.set(admitted.admission, done + 1);
  reminded.set(admitted.admission, sent + 1);
  return true;
}

/** Plugins that guard the end of a turn are asked first; then unfinished todos earn a reminder. */
export async function continueBeforeSettle(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly requestId: string;
  readonly signal?: AbortSignal | undefined;
}): Promise<boolean> {
  return (await continueForPlugins(input)) || (await remindOpenTodos(input));
}
