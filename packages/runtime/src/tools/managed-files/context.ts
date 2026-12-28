import { lstat, realpath } from "node:fs/promises";
import { relative, sep } from "node:path";
import type { ControlValue } from "../../../../protocol/src/session-contract.ts";
import type { GrantClaim } from "../../service/grants.ts";
import { JournalConflictError } from "../../storage/journal.ts";
import { DENIED_PATH_REASON, isDeniedPath } from "../denied-paths.ts";
import { searchExclusions } from "../workspace-search.ts";
import {
  type ManagedFileToolResult,
  type ManagedFileToolsInput,
  type PermissionGrant,
} from "./types.ts";
import { ownerHasCurrentAuthority, ownerIsRevoked, permissionGrants } from "./authority.ts";
import {
  WRITE_TAILS,
  digest,
  executionSnapshot,
  inside,
  journalScopeSnapshot,
  needsOwnConfirmation,
} from "./identity.ts";
import { cancelIntent, priorEffect } from "./intent.ts";

/** The refusal for a path on the denylist, shown to the model; the grant lookup also withholds it. */
const deniedRefusal = (path: string): ManagedFileToolResult | undefined =>
  isDeniedPath(path)
    ? { status: "rejected", reason: DENIED_PATH_REASON, forbidden: true }
    : undefined;

/** The refusal for a dotenv file the person (or `permissions.envFiles`) did not allow, shown to the model. */
const envFileRefusal = async (
  gate: ManagedFileToolsInput["envFiles"],
  path: string,
  signal?: AbortSignal,
): Promise<ManagedFileToolResult | undefined> => {
  const reason = await gate?.check(path, signal);
  return reason === undefined ? undefined : { status: "rejected", reason, forbidden: true };
};

async function withWriteLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = WRITE_TAILS.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const tail = previous.then(() => gate);
  WRITE_TAILS.set(key, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (WRITE_TAILS.get(key) === tail) WRITE_TAILS.delete(key);
  }
}

/** Per-tools-instance state: grants, consent claims, call de-duplication and write locks shared by every operation. */
export async function createManagedFileContext(options: ManagedFileToolsInput) {
  const root = await realpath(options.root);
  const rootInfo = await lstat(root, { bigint: true });
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new TypeError("managed file root must be a real directory");
  }
  const execution = executionSnapshot(options.execution);
  const scope = journalScopeSnapshot(options.scope);
  const grants = permissionGrants(root, options.policy);
  const configuredExcludes = [
    ...searchExclusions(options.policy.searchExcludes?.profile ?? []),
    ...searchExclusions(options.policy.searchExcludes?.workspace ?? []),
  ];
  const consent = options.consent;
  const claims = new Map<string, GrantClaim>();
  const consentGrants = new Map<
    string,
    {
      readonly base: PermissionGrant;
      readonly operation: "read" | "write" | "edit";
      readonly path: string;
      readonly file: string;
    }
  >();
  const activeCalls = new Map<
    string,
    { readonly signature: string; readonly promise: Promise<ManagedFileToolResult> }
  >();
  const grantFor = (
    operation: "read" | "edit" | "write",
    path: string,
    callId: string,
    required?: PermissionGrant,
  ): PermissionGrant | undefined => {
    if (isDeniedPath(path)) return undefined;
    const base =
      required ??
      grants.find((grant) => grant.operations.has(operation) && inside(grant.directory, path));
    if (!base || !consent) return base;
    const id = `consent:${digest(Buffer.from(JSON.stringify([operation, callId, path])))}`;
    consentGrants.set(id, {
      base,
      operation,
      path: options.addedRoot ? path : relative(root, path).split(sep).join("/"),
      file: path,
    });
    return { ...base, id };
  };
  const consentCurrent = (id: string): boolean => {
    if (!consent || !consentGrants.has(id)) return true;
    return (
      claims.get(id)?.current() ??
      consent.enforcement.current(execution.profileId, consent.authority)
    );
  };
  const approveNow = async <T extends { readonly approvalId: string }>(
    id: string,
    request: () => Promise<T | undefined>,
    remembered: () => T,
    binding: string,
  ): Promise<T | undefined> => {
    if (!consent) return request();
    const resource = consentGrants.get(id);
    if (!resource || !consentCurrent(id)) return undefined;
    const persistent = needsOwnConfirmation(resource.file, resource.operation)
      ? undefined
      : consent.enforcement.match(execution.profileId, consent.authority, {
          family: "file",
          operation: resource.operation,
          path: resource.path,
        });
    if (persistent) {
      claims.set(id, persistent);
      return remembered();
    }
    // Nobody is there to answer: what is not pre-approved is refused, not queued.
    if (consent.enforcement.unattended) return undefined;
    // Read before asking: grants saved earlier in this turn must not void this answer.
    const asked = await consent.enforcement.capture(execution.profileId);
    const response = await request();
    if (!response) return undefined;
    const claim = await consent.enforcement.approved(
      execution.profileId,
      asked,
      response.approvalId,
      execution,
      binding,
    );
    if (!claim) return undefined;
    claims.set(id, claim);
    return response;
  };
  const writeEnabled =
    options.owner.requestWrite !== undefined &&
    grants.some((grant) => grant.operations.has("write"));

  // Read-only calls of a turn may overlap; the person is still asked one question at a time.
  let approvals: Promise<unknown> = Promise.resolve();
  const approve = <T extends { readonly approvalId: string }>(
    id: string,
    request: () => Promise<T | undefined>,
    remembered: () => T,
    binding: string,
  ): Promise<T | undefined> => {
    const answered = approvals.then(() => approveNow(id, request, remembered, binding));
    approvals = answered.catch(() => undefined);
    return answered;
  };
  const revoked = async (...ids: readonly string[]): Promise<boolean> => {
    return (
      ids.some((id) => !consentCurrent(id)) ||
      (await ownerIsRevoked(
        options.owner,
        ...ids.map((id) => consentGrants.get(id)?.base.id ?? id),
      ))
    );
  };

  const hasCurrentAuthority = (...ids: readonly string[]): boolean => {
    return (
      ids.every(consentCurrent) &&
      ownerHasCurrentAuthority(
        options.owner,
        ...ids.map((id) => consentGrants.get(id)?.base.id ?? id),
      )
    );
  };

  const cancelWrite = async (
    callId: string,
    result: ManagedFileToolResult,
  ): Promise<ManagedFileToolResult> =>
    (await cancelIntent(options.journal, scope, callId)) ?? result;

  const withCall = (
    callId: string,
    signature: string,
    action: () => Promise<ManagedFileToolResult>,
  ): Promise<ManagedFileToolResult> => {
    const key = JSON.stringify([
      scope.identity.runtimeId,
      scope.identity.historyId,
      scope.identity.sessionId,
      scope.clientId,
      scope.submissionId,
      callId,
    ]);
    const current = activeCalls.get(key);
    if (current) {
      if (current.signature !== signature)
        throw new JournalConflictError("file call identity conflicts with active operation");
      return current.promise;
    }
    const promise = Promise.resolve()
      .then(action)
      .finally(() => {
        if (activeCalls.get(key)?.promise === promise) activeCalls.delete(key);
      });
    activeCalls.set(key, { signature, promise });
    return promise;
  };

  /**
   * A person's refusal at the approval prompt of a read or search: the call is journaled and
   * cancelled, because the conversation only accepts a refusal that cites a receipt.
   */
  const refuseAtApproval = (
    callId: string,
    signature: string,
    operation: ControlValue,
  ): Promise<ManagedFileToolResult> =>
    withCall(callId, signature, async () => {
      const intent = await options.journal.recordIntent(scope, callId, operation);
      return (
        priorEffect(intent) ?? (await cancelWrite(callId, { status: "denied", reason: "approval" }))
      );
    });

  return {
    options,
    root,
    rootInfo,
    execution,
    scope,
    grants,
    configuredExcludes,
    consent,
    consentGrants,
    grantFor,
    deniedRefusal,
    /** Only after `deniedRefusal`: a denied path never reaches the question. */
    envFileRefusal: (path: string, signal?: AbortSignal) =>
      envFileRefusal(options.envFiles, path, signal),
    approve,
    writeEnabled,
    revoked,
    hasCurrentAuthority,
    cancelWrite,
    refuseAtApproval,
    withCall,
    withWriteLock,
  };
}

export type ManagedFileContext = Awaited<ReturnType<typeof createManagedFileContext>>;
