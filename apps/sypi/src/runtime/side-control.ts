import { failure, type ControlResult, type RuntimeControl, type SideOutcome } from "./control.ts";

/** A runtime answer as an outcome: a failed call is a `failed` outcome, never a throw. */
export async function sideOutcome(run: () => Promise<SideOutcome>): Promise<SideOutcome> {
  try {
    return await run();
  } catch (error) {
    return { status: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The `/side` control over the runtime's side-question calls: failures come back as outcomes, never throws. */
export function sideControl(
  ask: (askId: string, question: string, context?: string) => Promise<SideOutcome>,
  cancel: (askId: string) => Promise<unknown>,
): NonNullable<RuntimeControl["side"]> {
  return {
    ask: (askId, question, context) => sideOutcome(() => ask(askId, question, context)),
    async cancel(askId): Promise<ControlResult> {
      try {
        await cancel(askId);
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
