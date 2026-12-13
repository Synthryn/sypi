import { isReadOnlySubmission, isUnattendedSubmission } from "../../sessions/admission-ceiling.ts";
import { issueClientSelectionToken } from "../../sessions/client-submit.ts";
import { offerPromotion } from "../../context/overflow.ts";
import { providerFamily } from "../../providers/_shared/model-controls.ts";
import type { ChildModelRef } from "../../../../protocol/src/child-work-contract.ts";
import {
  fallbackCause,
  promotionTarget,
  type AdmittedFallback,
  type FallbackCause,
  type FallbackTrigger,
  type ModelFallbackPolicy,
} from "../../sessions/provider-fallback.ts";
import type { SessionViewFailure } from "../../storage/session-views.ts";
import { accountRouting } from "./account-routing.ts";
import type { RuntimeContext } from "./context.ts";
import { providerBindingForReferences } from "./provider-binding.ts";
import type { PrivateRuntimeProvider } from "./types.ts";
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

/** Whether a turn may be sent again at all: no request of it got a reply, and nothing ties it to this model or this person's attention. */
export function resendable(ctx: RuntimeContext, input: ResendInput): boolean {
  const {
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
  } = input;
  // A turn is sent again only when no request of it got a reply: nothing was said or done that a second model could repeat.
  return (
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
  );
}

/** Why a failed turn is sent again on another model, or `undefined` when it must stay failed. */
export function resendCause(
  ctx: RuntimeContext,
  input: ResendInput,
): FallbackCause | "context-overflow" | undefined {
  const { status, observed, on } = input;
  if (status === "context-overflow") return resendable(ctx, input) ? status : undefined;
  return status === "provider-failed" && resendable(ctx, input)
    ? fallbackCause(
        { status: observed.status, unreachable: observed.rejection === "provider-unreachable" },
        on,
      )
    : undefined;
}

/**
 * The model a turn that overflows its context is sent to instead of compacting, when it is worth a try:
 * the target is bound and admitted by routing, its account is not turned off, and its window is known
 * and larger. Offers it to the turn's executor; none leaves compaction as it is.
 */
export function promotionOffer(
  ctx: RuntimeContext,
  input: ResendInput,
  primary: PrivateRuntimeProvider,
  policy: ModelFallbackPolicy,
): ChildModelRef | undefined {
  const choose = (): ChildModelRef | undefined => {
    const target = promotionTarget(policy, {
      family: providerFamily(primary),
      model: primary.selection.model,
    });
    const provider =
      target &&
      providerBindingForReferences(
        target.credentialReference,
        target.modelReference,
        ctx.providers,
      );
    // The provider's own largest window for each model, as listed.
    const from = ctx.accounts.supportedWindow(primary.selection.model);
    const to = provider && ctx.accounts.supportedWindow(provider.selection.model);
    return !target ||
      !accountRouting(policy, ctx.providers, primary).allows(target) ||
      ctx.accounts.isDisabled(target.credentialReference) ||
      from === undefined ||
      to === undefined ||
      to <= from ||
      !resendable(ctx, input)
      ? undefined
      : target;
  };
  const target = choose();
  if (target) offerPromotion(input.admitted.admission, () => choose() !== undefined);
  return target;
}

/** The line a resent turn's answer opens with. */
export function resendNotice(
  cause: FallbackCause | "context-overflow",
  from: string,
  to: string,
): string {
  return `[SyPi warning] ${
    cause === "context-overflow"
      ? `Switched to ${to} for this turn: ${from}'s context window is full.`
      : `${from} ${cause === "rate-limit" ? "is rate limited" : "is unavailable"}; ${to} answered instead.`
  }\n`;
}
