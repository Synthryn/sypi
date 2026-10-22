import { randomUUID } from "node:crypto";
import type { GrantSelector } from "../../packages/runtime/src/permissions/grants.ts";
import type {
  ApprovalConsentTarget,
  GrantDecision,
  GrantService,
} from "../../packages/runtime/src/service/grants.ts";

/** Exercises the same runtime-issued offer and journal CAS as a trusted client. */
export async function grantConsent(
  service: GrantService,
  execution: ApprovalConsentTarget["execution"],
  target: unknown,
  selector: GrantSelector,
  decision: GrantDecision = "always-workspace",
) {
  const approvalId = randomUUID();
  const displayed = await service.offers({ approvalId, execution, target, selectors: [selector] });
  const offer = displayed.offers.find(
    (candidate) =>
      candidate.scope.kind === (decision === "always-all" ? "all-workspaces" : "workspace"),
  );
  if (!offer) throw new Error("consent selector unavailable");
  await service.decide(
    approvalId,
    target,
    {
      decision,
      offerId: offer.id,
      expectedEpoch: displayed.epoch,
      revision: displayed.revision,
      highRiskConfirmed: offer.highRisk,
    },
    () => true,
  );
  return approvalId;
}
