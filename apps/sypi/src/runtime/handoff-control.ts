import type { SessionSwitch, SideOutcome } from "./control.ts";

/** What the summary request is: the instructions, the conversation material and the model role to run on. */
export interface HandoffSummaryRequest {
  readonly instructions: string;
  readonly material: string;
  readonly role: string;
}

/** Handing a session over: a summary from the runtime's model, then a new session that continues it. */
export interface HandoffControl {
  /** One model request; `askId` is cancelled with `side.cancel`. Failures come back as outcomes. */
  summarize(askId: string, request: HandoffSummaryRequest): Promise<SideOutcome>;
  /**
   * Starts a new session `name` under the active session's profile, records it as a handoff from
   * the active one (`excerpt` is what the library shows) and serves it. Nothing is copied and the
   * original is left as it was; refuses while a run is active.
   */
  start(request: { readonly name: string; readonly excerpt: string }): Promise<SessionSwitch>;
}
