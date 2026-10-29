import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import type {
  McpContextEntry,
  McpContextReference,
  McpContextResult,
  McpContextOriginal,
} from "../../../protocol/src/mcp-context.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  createOriginalStore,
  isExpiredOriginal,
  type OriginalStore,
} from "../artifacts/originals.ts";
import {
  validateGrantSelector,
  type AuthoritySnapshot,
  type GrantSelector,
  type McpContextGrantSelector,
} from "../permissions/grants.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { authorizeMcpContext, type McpContextConsentTarget } from "./context-consent.ts";
import type { CurrentMcpInvocationResult } from "./tool-catalogue.ts";

export const MCP_CONTEXT_EFFECT_ID = "context";
export interface SelectedMcpContext {
  readonly signal: AbortSignal;
  readonly serverId: string;
  readonly entry: McpContextEntry;
  current(): boolean;
  invoke(input: {
    readonly arguments: Readonly<Record<string, string>>;
    readonly authorizeInvocation: () => boolean;
    readonly signal?: AbortSignal;
  }): Promise<CurrentMcpInvocationResult>;
}

export function mcpContextScope(runtimeId: string, reference: McpContextReference): JournalScope {
  return {
    identity: {
      runtimeId,
      historyId: `mcp-context:${reference.operationId}`,
      sessionId: reference.operationId,
    },
    clientId: "mcp-context",
    submissionId: reference.operationId,
  };
}

/** The caller admits one private user control operation, never a model conversation. */
export async function executeMcpContextOperation(input: {
  readonly reference: McpContextReference;
  readonly scope: JournalScope;
  readonly execution: ExecutionIdentity;
  readonly selected: SelectedMcpContext;
  readonly arguments: Readonly<Record<string, string>>;
  readonly authority: AuthoritySnapshot | undefined;
  readonly grants: GrantEnforcement;
  readonly request: (target: McpContextConsentTarget) => Promise<boolean>;
  readonly journal: Journal;
  readonly originals: OriginalStore;
  readonly signal?: AbortSignal;
}): Promise<McpContextResult> {
  const reference = Object.freeze({
    operationId: input.reference.operationId,
    profileId: input.reference.profileId,
  });
  const scope: JournalScope = {
    identity: { ...input.scope.identity },
    clientId: input.scope.clientId,
    submissionId: input.scope.submissionId,
  };
  if (
    reference.profileId !== input.execution.profileId ||
    reference.operationId !== scope.submissionId
  )
    return { status: "denied", reference, reason: "operation-owner-mismatch" };
  let intentCreated = false;
  try {
    const authorization = await authorizeMcpContext({
      operationId: reference.operationId,
      execution: input.execution,
      serverId: input.selected.serverId,
      entry: input.selected.entry,
      arguments: input.arguments,
      authority: input.authority,
      grants: input.grants,
      request: input.request,
      isCurrent: () => input.selected.current(),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (!authorization || !authorization.current())
      return { status: "denied", reference, reason: "policy" };
    const operation: ControlObject = {
      kind: "mcp-context",
      grantId: authorization.grantId,
      serverId: input.selected.serverId,
      selector: { ...authorization.selector },
      descriptor: input.selected.entry.descriptor,
      generation: input.selected.entry.provenance.generation,
      execution: { ...authorization.execution },
      arguments: { ...authorization.arguments },
    };
    const intent = await input.journal.recordIntent(scope, MCP_CONTEXT_EFFECT_ID, operation);
    if (!intent.created)
      return { status: "unknown", reference, reason: "prior-effect-read-stored-output" };
    intentCreated = true;
    if (!intent.effect) return { status: "unknown", reference, reason: "missing-intent-receipt" };
    const result = await input.selected.invoke({
      arguments: authorization.arguments,
      authorizeInvocation: () => authorization.current(),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (result.status === "unknown")
      return {
        status: "unknown",
        reference,
        reason: result.diagnostic ? `outcome-unknown: ${result.diagnostic}` : "outcome-unknown",
      };
    if (result.status === "completed")
      await input.originals.capture(intent.effect, { operation, result: result.value });
    const settled = await input.journal.recordResult(
      scope,
      MCP_CONTEXT_EFFECT_ID,
      result.status === "completed" ? "completed" : "cancelled",
    );
    if (!settled.created)
      return { status: "unknown", reference, reason: "unconfirmed-local-receipt" };
    return result.status === "completed"
      ? { status: "completed", reference }
      : { status: "denied", reference, reason: "policy" };
  } catch {
    return {
      status: intentCreated ? "unknown" : "unavailable",
      reference,
      reason: intentCreated ? "outcome-unknown" : "operation-unavailable",
    };
  }
}

function object(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Stored data only: a missing/unknown original never causes another remote request. */
export async function readMcpContextOriginal(input: {
  readonly runtimeId: string;
  readonly reference: McpContextReference;
  readonly offset: number;
  readonly directory: string;
  readonly journal: Journal;
  readonly grants: GrantEnforcement;
}): Promise<McpContextOriginal> {
  const reference = {
    operationId: input.reference.operationId,
    profileId: input.reference.profileId,
  };
  const scope = mcpContextScope(input.runtimeId, reference);
  const effect = (await input.journal.readSubmission(scope))?.effects.find(
    (candidate) => candidate.effectId === MCP_CONTEXT_EFFECT_ID,
  );
  if (!effect || effect.outcome !== "completed" || effect.resultSequence === null)
    return { status: "unavailable" };
  const value = await createOriginalStore({
    directory: input.directory,
    scope,
    journal: input.journal,
  }).read(effect);
  if (!object(value) || !object(value["operation"])) return { status: "unavailable" };
  const operation = value["operation"];
  const execution = operation["execution"];
  const selector = operation["selector"];
  if (
    operation["kind"] !== "mcp-context" ||
    typeof operation["grantId"] !== "string" ||
    typeof operation["serverId"] !== "string" ||
    !object(execution) ||
    execution["profileId"] !== reference.profileId ||
    typeof execution["runId"] !== "string" ||
    typeof execution["generation"] !== "string" ||
    typeof execution["configRevision"] !== "string" ||
    !object(selector) ||
    selector["family"] !== "mcp-context"
  )
    return { status: "unavailable" };
  try {
    validateGrantSelector(selector as unknown as GrantSelector, { kind: "all-workspaces" });
  } catch {
    return { status: "unavailable" };
  }
  // The wire codec uses null-prototype records; grant snapshots use canonical JSON records.
  const selected = structuredClone(selector) as unknown as McpContextGrantSelector;
  const claim = await input.grants.retained(
    {
      profileId: reference.profileId,
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    },
    operation["grantId"],
    selected,
  );
  if (!claim?.current()) return { status: "unavailable" };
  if (isExpiredOriginal(value)) return { status: "expired" };
  const bytes = Buffer.from(JSON.stringify(value), "utf8");
  const offset = input.offset;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > bytes.length ||
    (offset < bytes.length && (bytes.readUInt8(offset) & 0xc0) === 0x80)
  )
    return { status: "unavailable" };
  let end = Math.min(bytes.length, offset + 8192);
  while (end > offset && end < bytes.length && (bytes.readUInt8(end) & 0xc0) === 0x80) end--;
  if (!claim.current()) return { status: "unavailable" };
  return {
    status: "available",
    reference,
    offset,
    text: bytes.subarray(offset, end).toString("utf8"),
    truncated: end < bytes.length,
    totalBytes: bytes.length,
    origin: {
      kind: "mcp-context",
      serverId: operation["serverId"],
      profileId: reference.profileId,
      ...selected,
      untrusted: true,
    },
  };
}
