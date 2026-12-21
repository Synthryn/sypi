import type { HandoffConfig } from "../config/domains/handoff.ts";
import { excerpt } from "../features/fork/model.ts";
import { handoffRequest, seedMessage } from "../features/handoff/model.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { SideOutcome } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { RpcResult, RpcState } from "./rpc.ts";

const EXCERPT_CHARS = 120;
let asks = 0;

const refuse = (error: string): RpcResult => ({ ok: false, error });

/**
 * `handoff`: summarize the idle session (or, with `local`, use the session's own to-dos, changed files
 * and recent conversation as the brief and ask no model), start a fresh session in the same workspace
 * that records the old one as its source, and serve it. `customInstructions` is the focus the summary
 * is asked to take. The reply carries the new `sessionId`, the `summary` and the `seed` message the
 * TUI would send first; sending it is the caller's choice (as a `prompt`). The old session is untouched.
 */
export function createRpcHandoff(
  session: RuntimeSession,
  client: ClientStore,
  state: RpcState,
  ui: HandoffConfig | undefined,
): Readonly<Record<string, (message: Record<string, unknown>) => Promise<RpcResult>>> {
  const { control } = session;
  return {
    handoff: async (message) => {
      const focus = message["customInstructions"];
      const local = message["local"];
      if (focus !== undefined && typeof focus !== "string")
        return refuse("customInstructions is a string");
      if (local !== undefined && typeof local !== "boolean")
        return refuse("local is true or false");
      if (state.busy()) return refuse("a run is active; wait for done or send abort");
      const handoff = control.handoff;
      if (handoff === undefined || ui === undefined)
        return refuse("this runtime cannot hand off sessions");
      const from = session.sessionId;
      if (from === undefined) return refuse("no session is open");
      client.flush();
      const request = handoffRequest(client.get(), from, ui, focus?.trim() ?? "");
      if (request === undefined) return refuse("this session has no conversation to hand off");
      let summary: string;
      if (local === true) summary = request.material;
      else {
        const askId = `handoff-rpc-${(asks += 1)}`;
        const outcome: SideOutcome = await handoff.summarize(askId, {
          ...request,
          role: ui.modelRole,
        });
        if (outcome.status !== "answered")
          return refuse(outcome.status === "failed" ? outcome.reason : "the summary was cancelled");
        summary = outcome.text;
      }
      if (summary.trim() === "") return refuse("the summary came back empty");
      const title = client.get().entities.sessions[from]?.title ?? "";
      const started = await handoff.start({ excerpt: excerpt(title, EXCERPT_CHARS) });
      if (!started.ok) return refuse(started.reason);
      client.switchSession(started.sessionId);
      state.switched(started.sessionId);
      return {
        ok: true,
        data: {
          sessionId: started.sessionId,
          from,
          summary: summary.trim(),
          seed: seedMessage(ui, summary),
        },
      };
    },
  };
}
