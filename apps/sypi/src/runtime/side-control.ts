import { failure, type ControlResult, type RuntimeControl, type SideOutcome } from "./control.ts";

/** The `/side` control over the runtime's side-question calls: failures come back as outcomes, never throws. */
export function sideControl(
  ask: (askId: string, question: string) => Promise<SideOutcome>,
  cancel: (askId: string) => Promise<unknown>,
): NonNullable<RuntimeControl["side"]> {
  return {
    async ask(askId, question) {
      try {
        return await ask(askId, question);
      } catch (error) {
        return { status: "failed", reason: error instanceof Error ? error.message : String(error) };
      }
    },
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
