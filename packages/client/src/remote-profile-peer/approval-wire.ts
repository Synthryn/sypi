import { isDeepStrictEqual } from "node:util";
import {
  validateGrantSelector,
  type GrantSelector,
} from "../../../runtime/src/permissions/grants.ts";
import type {
  ApprovalOffers,
  GrantDecision,
  GrantDecisionReceipt,
} from "../../../runtime/src/service/grants.ts";
import type { McpConsentTarget } from "../../../runtime/src/mcp/tool-consent.ts";
import type { McpContextApproval } from "../../../runtime/src/mcp/context-consent.ts";
import { parseControlValue } from "../../../protocol/src/session-contract.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../runtime/src/service/application/types.ts";
import { text } from "./wire.ts";
import type { PluginApproval, ProfileGrants } from "../remote-profile-peer.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

export type McpApproval = McpConsentTarget["target"];
const MCP_OPTIONAL = ["serverName", "toolCallId", "owner"] as const;
function assertMcpApproval(value: unknown): asserts value is McpApproval {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 6 + MCP_OPTIONAL.filter((key) => key in value).length ||
    MCP_OPTIONAL.some((key) => key in value && !text(value[key])) ||
    !text(value["approvalId"]) ||
    !text(value["binding"]) ||
    !text(value["tool"]) ||
    !isRecord(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4 ||
    !text(value["execution"]["profileId"]) ||
    !text(value["execution"]["runId"]) ||
    !text(value["execution"]["generation"]) ||
    !text(value["execution"]["configRevision"]) ||
    !isRecord(value["arguments"]) ||
    !isRecord(value["selector"])
  )
    throw new Error("invalid MCP approval");
  parseControlValue(new TextEncoder().encode(`${JSON.stringify(value["arguments"])}\n`));
  validateGrantSelector(value["selector"], {
    kind: "workspace",
    workspaceId: "validation",
  });
  if (value["selector"]["family"] !== "mcp" || value["selector"]["tool"] !== value["tool"])
    throw new Error("invalid MCP approval selector");
}
export function parseMcpApprovalPending(value: unknown): McpApproval {
  assertMcpApproval(value);
  return structuredClone(value);
}
function assertMcpContextApproval(value: unknown): asserts value is McpContextApproval {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 11 ||
    !text(value["approvalId"]) ||
    !text(value["operationId"]) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value["operationId"]) ||
    !text(value["reference"]) ||
    !/^[a-f0-9]{64}$/u.test(value["reference"]) ||
    !text(value["grantId"]) ||
    !text(value["binding"]) ||
    !text(value["serverId"]) ||
    !text(value["target"]) ||
    (value["operation"] !== "resource.read" && value["operation"] !== "prompt.get") ||
    !isRecord(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4 ||
    !text(value["execution"]["profileId"]) ||
    !text(value["execution"]["runId"]) ||
    !text(value["execution"]["generation"]) ||
    !text(value["execution"]["configRevision"]) ||
    !isRecord(value["arguments"]) ||
    Object.values(value["arguments"]).some((argument) => typeof argument !== "string") ||
    !isRecord(value["selector"])
  )
    throw new Error("invalid MCP context approval");
  validateGrantSelector(value["selector"], { kind: "all-workspaces" });
  if (
    value["selector"]["family"] !== "mcp-context" ||
    value["selector"]["operation"] !== value["operation"] ||
    value["selector"]["target"] !== value["target"]
  )
    throw new Error("invalid MCP context approval selector");
}
export function parseMcpContextApprovalPending(value: unknown): McpContextApproval {
  assertMcpContextApproval(value);
  return structuredClone(value);
}
function assertPluginApproval(value: unknown): asserts value is PluginApproval {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 8 ||
    !["approvalId", "binding", "occurrenceId", "actionId", "actionRevision", "operation"].every(
      (key) => text(value[key]),
    ) ||
    !isRecord(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4 ||
    !isRecord(value["selector"]) ||
    value["selector"]["family"] !== "plugin"
  )
    throw new Error("invalid plugin approval");
  const execution = value["execution"];
  if (
    !["profileId", "generation", "configRevision"].every((key) => text(execution[key])) ||
    !(execution["runId"] === null || text(execution["runId"]))
  )
    throw new Error("invalid plugin execution");
  validateGrantSelector(value["selector"], { kind: "all-workspaces" });
}
export function parsePluginApproval(value: unknown): PluginApproval {
  assertPluginApproval(value);
  return structuredClone(value);
}
export interface DisplayedGrantChoice {
  displayed: ApprovalOffers;
  offerId: string;
  highRiskConfirmed: boolean;
}

function assertApprovalOffers(
  value: unknown,
  approvalId: string,
  profileId: string,
  family: GrantSelector["family"],
): asserts value is ApprovalOffers {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 9 ||
    value["approvalId"] !== approvalId ||
    value["profileId"] !== profileId ||
    !text(value["workspaceId"]) ||
    !text(value["incarnation"]) ||
    typeof value["epoch"] !== "number" ||
    !Number.isSafeInteger(value["epoch"]) ||
    value["epoch"] < 0 ||
    !text(value["revision"]) ||
    !text(value["defaultOfferId"]) ||
    !Array.isArray(value["offers"]) ||
    value["offers"].length === 0 ||
    value["offers"].length > 520
  )
    throw new Error("invalid approval offers");
  const ids = new Set<string>();
  if (value["persistentUnavailableReason"] !== null && !text(value["persistentUnavailableReason"]))
    throw new Error("invalid persistence disclosure");
  for (const offer of value["offers"]) {
    if (
      !isRecord(offer) ||
      Object.keys(offer).length !== 5 ||
      !text(offer["id"]) ||
      ids.has(offer["id"]) ||
      !text(offer["risk"]) ||
      typeof offer["highRisk"] !== "boolean" ||
      !isRecord(offer["selector"]) ||
      !isRecord(offer["scope"])
    )
      throw new Error("invalid selector offer");
    validateGrantSelector(offer["selector"], offer["scope"]);
    if (
      (offer["scope"]["kind"] === "workspace" &&
        offer["scope"]["workspaceId"] !== value["workspaceId"]) ||
      ((offer["scope"]["kind"] === "all-workspaces" ||
        (offer["selector"]["family"] === "command" && offer["selector"]["mode"] !== "exact")) &&
        !offer["highRisk"])
    )
      throw new Error("invalid offer scope or risk");
    if (offer["selector"]["family"] !== family) throw new Error("invalid offer family");
    ids.add(offer["id"]);
  }
  const defaultOffer = value["offers"].find(
    (offer: unknown) => isRecord(offer) && offer["id"] === value["defaultOfferId"],
  );
  if (
    !isRecord(defaultOffer) ||
    !isRecord(defaultOffer["scope"]) ||
    defaultOffer["scope"]["kind"] !== "workspace"
  )
    throw new Error("invalid default offer");
}
export function parseApprovalOffers(
  value: unknown,
  approvalId: string,
  profileId: string,
  family: GrantSelector["family"],
): ApprovalOffers {
  assertApprovalOffers(value, approvalId, profileId, family);
  return value;
}

function assertProfileGrants(value: unknown, profileId: string): asserts value is ProfileGrants {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== (Object.hasOwn(value, "commandApprovalMode") ? 6 : 5) ||
    (Object.hasOwn(value, "commandApprovalMode") &&
      !["always-ask", "auto-approve", "approve-all"].includes(
        String(value["commandApprovalMode"]),
      )) ||
    value["profileId"] !== profileId ||
    !text(value["incarnation"]) ||
    typeof value["epoch"] !== "number" ||
    !Number.isSafeInteger(value["epoch"]) ||
    value["epoch"] < 0 ||
    !Array.isArray(value["grants"]) ||
    !Array.isArray(value["legacySources"])
  )
    throw new Error("invalid profile grants");
  const ids = new Set<string>();
  for (const grant of value["grants"]) {
    if (
      !isRecord(grant) ||
      Object.keys(grant).length !== (grant["status"] === "revoked" ? 12 : 11) ||
      grant["profileId"] !== profileId ||
      !text(grant["id"]) ||
      ids.has(grant["id"]) ||
      grant["schemaVersion"] !== 1 ||
      typeof grant["revision"] !== "number" ||
      !Number.isSafeInteger(grant["revision"]) ||
      grant["revision"] < 1 ||
      !text(grant["createdByConsentId"]) ||
      !text(grant["createdAt"]) ||
      !["manual", "starter", "legacy-migrated"].includes(String(grant["source"])) ||
      (grant["status"] !== "active" && grant["status"] !== "revoked") ||
      (grant["status"] === "revoked" && !text(grant["revokedAt"])) ||
      !isRecord(grant["selector"]) ||
      grant["family"] !== grant["selector"]["family"] ||
      !isRecord(grant["scope"])
    )
      throw new Error("invalid profile grant");
    validateGrantSelector(grant["selector"], grant["scope"]);
    ids.add(grant["id"]);
  }
  for (const source of value["legacySources"]) {
    if (
      !isRecord(source) ||
      Object.keys(source).length !== 5 ||
      !text(source["sourceId"]) ||
      !text(source["executable"]) ||
      !text(source["directory"]) ||
      typeof source["requireUserApproval"] !== "boolean" ||
      !["configured", "revoked", "migrated"].includes(String(source["status"]))
    )
      throw new Error("invalid legacy authority");
  }
}
export function parseProfileGrants(value: unknown, profileId: string): ProfileGrants {
  assertProfileGrants(value, profileId);
  return value;
}

function assertGrantDecision(
  value: unknown,
  decision: GrantDecision,
  choice: DisplayedGrantChoice,
): asserts value is GrantDecisionReceipt {
  const displayed = choice.displayed;
  const offer = displayed.offers.find((item) => item.id === choice.offerId);
  const expectedChoice = {
    deny: "deny",
    "allow-once": "once",
    "always-workspace": "workspace",
    "always-all": "all-workspaces",
  }[decision];
  if (
    !offer ||
    !isRecord(value) ||
    Object.keys(value).length !== 5 ||
    value["approvalId"] !== displayed.approvalId ||
    value["decision"] !== decision ||
    value["offerId"] !== offer.id ||
    value["revision"] !== displayed.revision ||
    !isRecord(value["receipt"])
  )
    throw new Error("invalid consent receipt");
  const receipt = value["receipt"];
  const persistent = decision === "always-workspace" || decision === "always-all";
  if (
    Object.keys(receipt).length !== (persistent ? 5 : 4) ||
    receipt["choice"] !== expectedChoice ||
    receipt["epoch"] !== displayed.epoch + (persistent ? 1 : 0) ||
    !text(receipt["createdAt"]) ||
    !isRecord(receipt["offer"])
  )
    throw new Error("invalid consent epoch");
  const accepted = receipt["offer"];
  if (
    Object.keys(accepted).length !== 15 ||
    accepted["approvalId"] !== displayed.approvalId ||
    accepted["profileId"] !== displayed.profileId ||
    accepted["workspaceId"] !== displayed.workspaceId ||
    accepted["incarnation"] !== displayed.incarnation ||
    accepted["expectedEpoch"] !== displayed.epoch ||
    accepted["riskRevision"] !== displayed.revision ||
    accepted["highRiskConfirmed"] !== offer.highRisk ||
    ![
      "consentId",
      "userOrigin",
      "executionId",
      "configRevision",
      "operationDigest",
      "grantId",
    ].every((key) => text(accepted[key])) ||
    !isDeepStrictEqual(accepted["selector"], offer.selector) ||
    !isDeepStrictEqual(accepted["scope"], offer.scope)
  )
    throw new Error("consent offer identity changed");
  if (persistent) {
    const snapshot = parseProfileGrants(
      {
        profileId: displayed.profileId,
        incarnation: displayed.incarnation,
        epoch: receipt["epoch"],
        grants: [receipt["grant"]],
        legacySources: [],
      },
      displayed.profileId,
    );
    const grant = snapshot.grants[0];
    if (
      !grant ||
      grant.id !== accepted["grantId"] ||
      grant.createdByConsentId !== accepted["consentId"] ||
      grant.revision !== 1 ||
      grant.status !== "active" ||
      !isDeepStrictEqual(grant.selector, offer.selector) ||
      !isDeepStrictEqual(grant.scope, offer.scope)
    )
      throw new Error("consent grant identity changed");
  }
}
export function parseGrantDecision(
  value: unknown,
  decision: GrantDecision,
  choice: DisplayedGrantChoice,
): GrantDecisionReceipt {
  assertGrantDecision(value, decision, choice);
  return value;
}

/** Indices of the hunks a redaction changed: at most one per hunk, each in range. */
function maskedShape(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 4096 &&
    value.every((index) => Number.isSafeInteger(index) && index >= 0 && index < 4096)
  );
}

function approvalPreviewShape(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const masked = Object.hasOwn(value, "masked");
  const shrinks = Object.hasOwn(value, "shrinks");
  const size = value["shrinks"];
  return (
    Object.keys(value).length === 4 + Number(masked) + Number(shrinks) &&
    (!shrinks ||
      (isRecord(size) &&
        Object.keys(size).length === 2 &&
        Number.isSafeInteger(size["from"]) &&
        Number.isSafeInteger(size["to"]))) &&
    (!masked || maskedShape(value["masked"])) &&
    typeof value["patch"] === "string" &&
    value["patch"].length <= 1_048_576 &&
    Number.isSafeInteger(value["added"]) &&
    Number.isSafeInteger(value["removed"]) &&
    typeof value["truncated"] === "boolean"
  );
}

function assertPrivateRuntimeApproval(value: unknown): asserts value is PrivateRuntimeApproval {
  const legacyKeys = [
    "approvalId",
    "approvalBinding",
    "grantId",
    "execution",
    "path",
    "resourcePath",
    "expectedRevision",
    "replacementDigest",
    "replacement",
  ];
  const currentKeys = [...legacyKeys.slice(0, 2), "operation", "principal", ...legacyKeys.slice(2)];
  const extra = isRecord(value) && Object.hasOwn(value, "preview") ? 1 : 0;
  if (
    !isRecord(value) ||
    !(
      (Object.keys(value).length === legacyKeys.length + extra &&
        legacyKeys.every((key) => Object.hasOwn(value, key))) ||
      (Object.keys(value).length === currentKeys.length + extra &&
        currentKeys.every((key) => Object.hasOwn(value, key)))
    ) ||
    !isRecord(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4
  ) {
    throw new Error("private runtime returned an invalid pending approval");
  }
  const execution = value["execution"];
  if (
    !text(value["approvalId"]) ||
    !text(value["approvalBinding"]) ||
    !text(value["grantId"]) ||
    !text(value["path"]) ||
    !text(value["resourcePath"]) ||
    !text(value["expectedRevision"]) ||
    !text(value["replacementDigest"]) ||
    typeof value["replacement"] !== "string" ||
    value["replacement"].length > 1_048_576 ||
    !text(execution["profileId"]) ||
    !text(execution["runId"]) ||
    !text(execution["generation"]) ||
    !text(execution["configRevision"])
  ) {
    throw new Error("private runtime returned an invalid pending approval");
  }
  if (Object.hasOwn(value, "operation")) {
    const principal = value["principal"];
    if (
      (value["operation"] !== "read" &&
        value["operation"] !== "edit" &&
        value["operation"] !== "create" &&
        value["operation"] !== "replace") ||
      !isRecord(principal) ||
      Object.keys(principal).length !== 3 ||
      principal["kind"] !== "model" ||
      (principal["provider"] !== "responses" &&
        principal["provider"] !== "messages" &&
        principal["provider"] !== "generate-content" &&
        principal["provider"] !== "chat-completions" &&
        principal["provider"] !== "bedrock-converse" &&
        principal["provider"] !== "acp") ||
      !text(principal["model"])
    ) {
      throw new Error("private runtime returned an invalid approval operation or principal");
    }
  }
  if (extra === 1 && !approvalPreviewShape(value["preview"])) {
    throw new Error("private runtime returned an invalid approval preview");
  }
}
export function privateRuntimeApproval(value: unknown): PrivateRuntimeApproval | undefined {
  if (value === undefined) return undefined;
  assertPrivateRuntimeApproval(value);
  return value;
}

function assertPrivateRuntimeCommandApproval(
  value: unknown,
): asserts value is PrivateRuntimeCommandApproval {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== (Object.hasOwn(value, "personMustDecide") ? 10 : 9) ||
    ![
      "approvalId",
      "callId",
      "execution",
      "mode",
      "reason",
      "action",
      "bindings",
      "rationale",
      "grantId",
    ].every((key) => Object.hasOwn(value, key))
  ) {
    throw new Error("private runtime returned an invalid pending command approval");
  }
  const execution = value["execution"];
  const bindings = value["bindings"];
  const action = value["action"];
  let actionBytes = 0;
  try {
    actionBytes = Buffer.byteLength(JSON.stringify(action) ?? "", "utf8");
  } catch {
    throw new Error("private runtime returned an invalid command action projection");
  }
  if (
    !text(value["approvalId"]) ||
    !text(value["callId"]) ||
    !text(value["grantId"]) ||
    (Object.hasOwn(value, "personMustDecide") && !text(value["personMustDecide"])) ||
    (value["mode"] !== "always-ask" &&
      value["mode"] !== "auto-approve" &&
      value["mode"] !== "approve-all") ||
    !text(value["reason"]) ||
    !isRecord(action) ||
    actionBytes > 48 * 1024 ||
    typeof value["rationale"] !== "string" ||
    Buffer.byteLength(value["rationale"], "utf8") > 16 * 1024 ||
    !isRecord(bindings) ||
    Object.keys(bindings).length !== 4 ||
    !["action", "context", "policy", "decision"].every((key) => text(bindings[key])) ||
    !isRecord(execution) ||
    Object.keys(execution).length !== 4 ||
    !text(execution["profileId"]) ||
    !text(execution["runId"]) ||
    !text(execution["generation"]) ||
    !text(execution["configRevision"])
  ) {
    throw new Error("private runtime returned an invalid pending command approval");
  }
}
export function privateRuntimeCommandApproval(
  value: unknown,
): PrivateRuntimeCommandApproval | undefined {
  if (value === undefined) return undefined;
  assertPrivateRuntimeCommandApproval(value);
  return value;
}
