import type {
  createRemoteProfilePeer,
  PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import { failure, type ApprovalChoice, type ControlResult } from "./control.ts";

type Peer = ReturnType<typeof createRemoteProfilePeer>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const show = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));

const parseEffect = (operation: string): unknown => {
  try {
    return JSON.parse(operation);
  } catch {
    return undefined;
  }
};

/** The tool's manifest asks for approval on every call. */
const everyCall = (approval: PluginApproval): boolean => {
  const effect = parseEffect(approval.operation);
  return isRecord(effect) && effect["everyCall"] === true;
};

/** The lines of what an effect asks to do: a tool call's arguments, else its flat fields. */
function operationLines(operation: string): string[] {
  const effect = parseEffect(operation);
  if (!isRecord(effect)) return [operation];
  const args = isRecord(effect["arguments"]) ? effect["arguments"] : {};
  const fields = Object.entries(effect).filter(
    ([key]) =>
      !["kind", "toolId", "revision", "arguments", "description", "everyCall"].includes(key),
  );
  return [...Object.entries(args), ...fields].map(([key, value]) => `${key}: ${show(value)}`);
}

/** What a package's request asks for, in the words the approval dock shows. */
export function describePluginApproval(approval: PluginApproval): ApprovalDetail {
  const { selector } = approval;
  return {
    tool: `${selector.packageId}: ${selector.targetId}`,
    arguments: operationLines(approval.operation).join("\n"),
    scope: everyCall(approval)
      ? `${selector.capability} for ${selector.packageId}: every call asks`
      : `${selector.capability} for ${selector.packageId}`,
    ...(everyCall(approval) ? { everyCall: true as const } : { session: true as const }),
  };
}

/** The session grant's identity: this package's exact capability and target, in this session. */
const grantKey = (sessionId: string, approval: PluginApproval): string =>
  JSON.stringify([sessionId, approval.execution.profileId, approval.selector]);

/**
 * Package consent requests the runtime pushes while a package's tool or effect waits: each is held
 * until the person answers in the approval dock. "Allow for the session" is remembered here, in
 * memory, for exactly the same package capability and target in the same session, and answers
 * that request's later twins with a single allow.
 */
export function createPluginConsent(deps: {
  readonly connection: Pick<Awaited<ReturnType<typeof connectPrivateLocalService>>, "onFrame">;
  readonly peer: Peer;
  readonly sessionId: () => string;
  /** The held requests changed: read `waiting` again. */
  readonly changed: () => void;
}) {
  const { connection, peer, sessionId, changed } = deps;
  const held = new Map<string, PluginApproval>();
  const granted = new Set<string>();
  const release = (approvalId: string): void => {
    if (held.delete(approvalId)) changed();
  };
  // An answer elsewhere, or the run ending, withdraws the request.
  const stopEnding = connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.plugin.approval.resolved")
      return;
    const approval = isRecord(envelope.params) ? envelope.params["approval"] : undefined;
    if (isRecord(approval) && typeof approval["approvalId"] === "string")
      release(approval["approvalId"]);
  });
  const stop = peer.onPluginApproval((approval) => {
    if (!everyCall(approval) && granted.has(grantKey(sessionId(), approval))) {
      void peer.decidePluginApproval(approval, "allow-once").catch(() => undefined);
      return;
    }
    held.set(approval.approvalId, approval);
    changed();
  });
  /** Remembers the grant and lets the requests already waiting for the same thing through. */
  const grant = async (approval: PluginApproval): Promise<void> => {
    const key = grantKey(sessionId(), approval);
    granted.add(key);
    for (const twin of held.values()) {
      if (twin.approvalId === approval.approvalId || grantKey(sessionId(), twin) !== key) continue;
      held.delete(twin.approvalId);
      await peer.decidePluginApproval(twin, "allow-once").catch(() => undefined);
    }
  };
  return {
    /** What each held request asks for, by request id. */
    waiting: (): Record<string, ApprovalDetail> =>
      Object.fromEntries(
        [...held.values()].map((approval) => [
          approval.approvalId,
          describePluginApproval(approval),
        ]),
      ),
    owns: (approvalId: string): boolean => held.has(approvalId),
    async answer(approvalId: string, choice: ApprovalChoice): Promise<ControlResult> {
      const approval = held.get(approvalId);
      if (approval === undefined)
        return { ok: false, reason: "that approval is no longer pending" };
      try {
        if (choice === "always" && everyCall(approval))
          return { ok: false, reason: "this tool asks for approval on every call" };
        if (choice === "always") {
          const displayed = await peer.getPluginApprovalOffers(approval);
          const offer = displayed.offers.find((item) => item.scope.kind === "workspace");
          if (displayed.persistentUnavailableReason !== null)
            return { ok: false, reason: displayed.persistentUnavailableReason };
          if (offer === undefined || offer.highRisk)
            return {
              ok: false,
              reason: "a lasting grant for this needs confirming in the full client",
            };
          await peer.decidePluginApproval(approval, "always-workspace", {
            displayed,
            offerId: offer.id,
            highRiskConfirmed: false,
          });
        } else {
          await peer.decidePluginApproval(approval, choice === "deny" ? "deny" : "allow-once");
          if (choice === "session" && !everyCall(approval)) await grant(approval);
        }
        release(approvalId);
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    dispose: () => {
      stop();
      stopEnding();
    },
  };
}
