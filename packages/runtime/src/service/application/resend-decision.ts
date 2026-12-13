import { isReadOnlySubmission, isUnattendedSubmission } from "../../sessions/admission-ceiling.ts";
import { issueClientSelectionToken } from "../../sessions/client-submit.ts";
import {
  fallbackCause,
  type AdmittedFallback,
  type FallbackCause,
  type FallbackTrigger,
} from "../../sessions/provider-fallback.ts";
import type { SessionViewFailure } from "../../storage/session-views.ts";
import type { RuntimeContext } from "./context.ts";
import type { Admitted } from "./queued-execution.ts";
import type { SessionContext } from "./runtime-state.ts";

/** What one failed turn looked like to its owner: the inputs of the decision to send it again. */
export interface ResendInput {
  readonly status: string | undefined;
  readonly observed: {
    readonly rejection?: SessionViewFailure;
    readonly status?: number;
    readonly responded?: boolean;
  };
  readonly promptText: string | undefined;
  readonly root: boolean;
  readonly childSignal: AbortSignal | undefined;
  readonly submitted: unknown;
  readonly turnRole: string | undefined;
  readonly current: SessionContext;
  readonly connectionId: string;
  readonly captured: AdmittedFallback;
  readonly submissionKey: string;
  readonly admitted: Admitted;
  readonly on: FallbackTrigger;
}

/** Why a failed turn is sent again on another model, or `undefined` when it must stay failed. */
export function resendCause(ctx: RuntimeContext, input: ResendInput): FallbackCause | undefined {
  const {
    status,
    observed,
    promptText,
    root,
    childSignal,
    submitted,
    turnRole,
    current,
    connectionId,
    captured,
    submissionKey,
    admitted,
    on,
  } = input;
  // A turn is sent again only when no request of it got a reply: nothing was said or done that a second model could repeat.
  return status === "provider-failed" &&
    observed.responded !== true &&
    observed.rejection !== "request-refused" &&
    promptText !== undefined &&
    root &&
    childSignal === undefined &&
    submitted === undefined &&
    turnRole !== "vision" &&
    // A closed window's turn resends while any window shows its session.
    (ctx.windows.get(connectionId)?.session ?? (ctx.isShown(current) && current)) === current &&
    // A resend is admitted under the selection of the moment it is made: only if that is still the one this turn had.
    issueClientSelectionToken(ctx.trustedSelection(current, connectionId)) === captured.selection &&
    !ctx.packageDelegations.has(submissionKey) &&
    !isUnattendedSubmission(admitted) &&
    !isReadOnlySubmission(admitted)
    ? fallbackCause(
        { status: observed.status, unreachable: observed.rejection === "provider-unreachable" },
        on,
      )
    : undefined;
}
