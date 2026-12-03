import type { ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";

/** `/clear`: the confirmation, the call, and its refusal. */
export type ClearUi =
  | { readonly phase: "idle" }
  | { readonly phase: "confirm" }
  | { readonly phase: "clearing" }
  | { readonly phase: "failed"; readonly reason: string };

/** Empties the session's context in place, asking first when the session has messages. */
export function createClear<S extends { readonly clear: ClearUi }>(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly config: Store<SypiConfig>;
  readonly ui: Store<S>;
  readonly running: () => boolean;
  /** Called once the context is empty, to forget what depended on the old one. */
  readonly reset: () => void;
  readonly refresh: () => void;
}) {
  const { client, control, config } = deps;
  const set = (next: ClearUi): void => deps.ui.set((state) => ({ ...state, clear: next }));

  async function now(): Promise<ActionResult> {
    const words = config.get().contextView;
    if (control.clearContext === undefined) {
      const reason = "this runtime cannot clear the context";
      set({ phase: "failed", reason });
      return { ok: false, reason };
    }
    set({ phase: "clearing" });
    const result = await control.clearContext();
    if (!result.ok) {
      set({ phase: "failed", reason: result.reason });
      return result;
    }
    set({ phase: "idle" });
    deps.reset();
    postNotice(client, words.clearDone);
    deps.refresh();
    return { ok: true, message: words.clearDone };
  }

  return {
    run(runningContext: boolean): Promise<ActionResult> | ActionResult {
      if (control.clearContext === undefined) {
        return { ok: false, reason: "this runtime cannot clear the context" };
      }
      if (runningContext || deps.running()) {
        return { ok: false, reason: "wait for the run to finish or stop it first" };
      }
      const session = client.get().activeSessionId;
      const messages =
        session === undefined
          ? 0
          : (client.get().entities.sessions[session]?.messageIds.length ?? 0);
      if (messages > 0 && config.get().contextView.confirmClear) {
        set({ phase: "confirm" });
        return { ok: true, message: "confirm clearing the context" };
      }
      return now();
    },
    confirm: (): Promise<ActionResult> | ActionResult =>
      deps.ui.get().clear.phase === "confirm"
        ? now()
        : { ok: false, reason: "nothing is waiting for confirmation" },
    cancel(): ActionResult {
      set({ phase: "idle" });
      return { ok: true };
    },
  };
}
