import type { ModelRole } from "../../../../protocol/src/model-controls.ts";
import type { ResolvedProfile } from "../../profiles/resolve.ts";
import { withRequestTuning } from "../../providers/_shared/model-controls.ts";
import { keyOf } from "../../sessions/child-fallback.ts";
import { chainFor, isLocalRole } from "../../sessions/provider-fallback.ts";
import type { SideAnswer } from "../side-question.ts";
import type { RuntimeContext } from "./context.ts";
import { providerBindingForReferences } from "./provider-binding.ts";
import type { PrivateRuntimeProvider } from "./types.ts";

/**
 * Asks the role's model, then each model of the role's fallback chain (else the shared chain) while
 * the answer is a failure. A tool-less side request has no reply to repeat, so any failure moves on;
 * a cancelled or answered request ends the chain, and so does a role with no usable model of its own.
 */
export async function askRoleChain(
  ctx: RuntimeContext,
  profile: ResolvedProfile,
  role: ModelRole | undefined,
  ask: (provider: PrivateRuntimeProvider) => Promise<SideAnswer>,
  /** The session asking, when there is one: the account it would turn on. */
  sessionKey?: string,
): Promise<SideAnswer> {
  const own = ctx.providerForRole(profile, role, undefined, {
    ...(sessionKey === undefined ? {} : { key: sessionKey }),
    peek: true,
  });
  if (!own)
    return {
      status: "failed",
      reason: isLocalRole(ctx.modelFallback.policy, role)
        ? `the ${role} role's local server is not bound or not allowed`
        : "no model is selected",
    };
  const tried = new Set<string>();
  const candidates = [own];
  for (const ref of chainFor(ctx.modelFallback.policy, role)) {
    const bound = providerBindingForReferences(
      ref.credentialReference,
      ref.modelReference,
      ctx.providers,
    );
    if (bound)
      candidates.push(
        withRequestTuning(bound, ctx.requestTuning, (model) =>
          ctx.accounts.supportedWindow(bound.providerId, model),
        ),
      );
  }
  let answer: SideAnswer = { status: "failed", reason: "no model is selected" };
  for (const provider of candidates) {
    if (tried.has(keyOf(provider))) continue;
    tried.add(keyOf(provider));
    answer = await ask(provider);
    if (answer.status !== "failed") break;
  }
  return answer;
}
