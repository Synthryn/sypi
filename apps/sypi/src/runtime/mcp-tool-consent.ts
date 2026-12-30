import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  parseMcpApprovalPending,
  type McpApproval,
} from "../../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { CatalogEntry } from "../../../../packages/runtime/src/plugins/catalog.ts";
import { showForApproval } from "../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import { failure, type ApprovalChoice, type ControlResult } from "./control.ts";
import { createPluginConsent, delegationPackage } from "./plugin-consent.ts";

/** What a configured server's tool call asks for, in the words the approval dock shows. */
function describe(approval: McpApproval): ApprovalDetail {
  const server = showForApproval(approval.serverName ?? approval.selector.serverIdentity);
  return {
    tool: `${server}.${showForApproval(approval.tool)}`,
    arguments: Object.entries(approval.arguments)
      .map(([key, value]) =>
        // Indented after a line break, so a value cannot pass for another argument.
        showForApproval(
          `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
          "\n\t",
        ).replaceAll("\n", "\n  "),
      )
      .join("\n"),
    scope: `tool of the MCP server ${server}: every call asks`,
    everyCall: true,
    mcp: true,
  };
}

/**
 * The consent prompts the runtime pushes while a configured MCP server's tool waits. Each is held
 * until the person answers in the approval dock, once or not at all. A host tool's prompt (it names
 * its owner) belongs to the program that declared the tool.
 */
function createMcpToolConsent(deps: {
  readonly connection: Pick<PrivateLocalConnection, "onFrame">;
  readonly peer: Pick<RemoteProfilePeer, "decideMcpApproval">;
  /** The held requests changed: read `waiting` again. */
  readonly changed: () => void;
}) {
  const held = new Map<string, McpApproval>();
  const stop = deps.connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.mcp.approval.pending")
      return;
    const approval = parseMcpApprovalPending(envelope.params);
    if (approval.owner !== undefined) return;
    held.set(approval.approvalId, approval);
    deps.changed();
  });
  return {
    /** What each held request asks for, by request id. */
    waiting: (): Record<string, ApprovalDetail> =>
      Object.fromEntries([...held].map(([id, approval]) => [id, describe(approval)])),
    owns: (approvalId: string): boolean => held.has(approvalId),
    async answer(approvalId: string, choice: ApprovalChoice): Promise<ControlResult> {
      const approval = held.get(approvalId);
      if (approval === undefined)
        return { ok: false, reason: "that approval is no longer pending" };
      if (choice !== "once" && choice !== "deny")
        return { ok: false, reason: "this asks for approval on every call" };
      try {
        await deps.peer.decideMcpApproval(approval, choice === "once" ? "allow-once" : "deny");
        held.delete(approvalId);
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    dispose: stop,
  };
}

/** Every consent request the runtime pushes rather than saves: a package's and an MCP tool's. */
export function createDockConsent({
  packages,
  ...deps
}: Omit<Parameters<typeof createPluginConsent>[0], "delegationPin"> & {
  readonly packages: readonly CatalogEntry[] | undefined;
}) {
  const plugins = createPluginConsent({ ...deps, delegationPin: delegationPackage(packages) });
  const tools = createMcpToolConsent(deps);
  return {
    elsewhere: plugins.elsewhere,
    waiting: (): Record<string, ApprovalDetail> => ({ ...plugins.waiting(), ...tools.waiting() }),
    owns: (approvalId: string): boolean => plugins.owns(approvalId) || tools.owns(approvalId),
    answer: (approvalId: string, choice: ApprovalChoice): Promise<ControlResult> =>
      (tools.owns(approvalId) ? tools : plugins).answer(approvalId, choice),
    dispose: () => {
      plugins.dispose();
      tools.dispose();
    },
  };
}
