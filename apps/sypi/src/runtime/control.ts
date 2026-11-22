/** What the client can ask of the runtime, as the actions and the run-control feature see it. */
export type ControlResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** `once` allows this one request, `always` grants it from now on, `deny` refuses it. */
export type ApprovalChoice = "once" | "always" | "deny";

export interface RuntimeControl {
  /** Submit `text` as a prompt to the active session. Resolves once the runtime admitted or refused it. */
  send(text: string): Promise<ControlResult>;
  /** Ask the runtime to stop the active run. Resolves once the request was acknowledged, not when the run ended. */
  stop(): Promise<ControlResult>;
  /**
   * Answer the approval `approvalId` and no other. Refuses, without answering anything, when the
   * runtime no longer has that approval pending (it was resolved elsewhere or the run ended).
   */
  approve(approvalId: string, choice: ApprovalChoice): Promise<ControlResult>;
}

export const failure = (error: unknown): ControlResult => ({
  ok: false,
  reason: error instanceof Error ? error.message : String(error),
});
