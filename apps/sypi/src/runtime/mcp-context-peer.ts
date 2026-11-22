import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { McpContextApproval } from "../../../../packages/runtime/src/mcp/context-consent.ts";
import { failure, type ControlResult } from "./control.ts";
import type {
  McpConsent,
  McpContextItem,
  McpContextOutcome,
  McpContextPage,
  McpContextRequest,
  McpContextSource,
  McpMappings,
  McpOriginal,
} from "./mcp-context.ts";

type Peer = ReturnType<typeof createRemoteProfilePeer>;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const nameOf = (entry: {
  readonly descriptor: Readonly<Record<string, unknown>>;
  readonly target: string;
}): string => {
  const { title, name } = entry.descriptor;
  return typeof title === "string" && title !== ""
    ? title
    : typeof name === "string" && name !== ""
      ? name
      : entry.target;
};

/**
 * MCP context over the runtime's private peer. Every operation is bound to the profile that was
 * active when it started: consent for another profile is never shown, an answer after the profile
 * moved is refused, and stored output is only read for the profile that stored it.
 */
export function peerMcpContext(peer: Peer, profile: () => string | undefined): McpContextSource {
  const bound = new Map<string, string>();
  const consentOf = (approval: McpContextApproval): McpConsent => ({
    operation: approval.operation,
    target: approval.target,
    serverId: approval.serverId,
    arguments: approval.arguments as Readonly<Record<string, string>>,
    async offers() {
      try {
        const displayed = await peer.getMcpContextApprovalOffers?.(approval);
        if (displayed === undefined) return { ok: false, reason: "no consent offers" };
        return {
          ok: true,
          defaultId: displayed.defaultOfferId,
          offers: displayed.offers.map((offer) => ({
            id: offer.id,
            scope: offer.scope.kind,
            risk: offer.risk,
            highRisk: offer.highRisk,
          })),
        };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    async decide(decision, offerId, highRiskConfirmed): Promise<ControlResult> {
      if (profile() !== approval.execution.profileId) {
        return { ok: false, reason: "the profile changed" };
      }
      try {
        const displayed = await peer.getMcpContextApprovalOffers?.(approval);
        if (displayed === undefined) return { ok: false, reason: "no consent offers" };
        await peer.decideMcpContextApproval?.(approval, decision, {
          displayed,
          offerId,
          highRiskConfirmed,
        });
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
  });
  return {
    owner: profile,
    async mappings(): Promise<McpMappings> {
      const profileId = profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      try {
        const settings = await peer.getMcpSettings(profileId);
        return {
          ok: true,
          commands: Object.entries(settings.servers).flatMap(([serverId, setting]) =>
            setting.source === "profile" && setting.definition.enabled
              ? Object.entries(setting.definition.promptCommands ?? {}).map(
                  ([command, prompt]) => ({ serverId, command, prompt }),
                )
              : [],
          ),
        };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    async page(serverId, cursor): Promise<McpContextPage> {
      const profileId = profile();
      if (profileId === undefined || peer.pageMcpContexts === undefined) {
        return { ok: false, reason: "no profile is open" };
      }
      try {
        const page = await peer.pageMcpContexts(profileId, serverId, cursor);
        const items: McpContextItem[] = page.entries.map((entry) => ({
          reference: entry.reference,
          family: entry.family === "resources" ? "resource" : "prompt",
          name: nameOf(entry),
        }));
        return {
          ok: true,
          items,
          ...(page.nextCursor === undefined ? {} : { next: page.nextCursor }),
        };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    async invoke(request: McpContextRequest, onConsent): Promise<McpContextOutcome> {
      const profileId = profile();
      if (profileId === undefined || peer.invokeMcpContext === undefined) {
        return { status: "unavailable", reason: "no profile is open" };
      }
      bound.set(request.operationId, profileId);
      const stop = peer.onMcpContextApproval?.((approval) => {
        if (
          approval.operationId === request.operationId &&
          approval.execution.profileId === profileId &&
          profile() === profileId
        ) {
          onConsent(consentOf(approval));
        }
      });
      try {
        const result = await peer.invokeMcpContext({
          operationId: request.operationId,
          profileId,
          serverId: request.serverId,
          reference: request.reference,
          arguments: request.arguments,
        });
        return {
          status: result.status,
          ...(result.reason === undefined ? {} : { reason: result.reason }),
        };
      } catch {
        return { status: "unknown" };
      } finally {
        stop?.();
      }
    },
    async cancel(operationId): Promise<ControlResult> {
      const profileId = bound.get(operationId);
      if (profileId === undefined || peer.cancelMcpContext === undefined) {
        return { ok: false, reason: "that operation is not pending" };
      }
      try {
        await peer.cancelMcpContext({ operationId, profileId });
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    async original(operationId, offset): Promise<McpOriginal> {
      const profileId = bound.get(operationId);
      // Output of another profile's operation is never read back.
      if (
        profileId === undefined ||
        profileId !== profile() ||
        peer.getMcpContextOriginal === undefined
      ) {
        return { status: "unavailable" };
      }
      try {
        const value = await peer.getMcpContextOriginal({ operationId, profileId }, offset);
        if (value.status !== "available") return { status: value.status };
        const origin = value.origin["serverId"];
        return {
          status: "available",
          text: value.text,
          offset: value.offset,
          bytes: Buffer.byteLength(value.text, "utf8"),
          truncated: value.truncated,
          totalBytes: value.totalBytes,
          serverId: typeof origin === "string" ? origin : "",
        };
      } catch (error) {
        return { status: "failed", reason: reasonOf(error) };
      }
    },
  };
}
