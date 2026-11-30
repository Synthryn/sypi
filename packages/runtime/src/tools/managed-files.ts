import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { AuthoritySnapshot } from "../permissions/grants.ts";
import type { GrantClaim, GrantEnforcement } from "../service/grants.ts";
import { isExpiredOriginal, type OriginalStore } from "../artifacts/originals.ts";
import { redactStructured } from "../redaction/structured.ts";
import {
  JournalConflictError,
  matchesJournalOperation,
  type Journal,
  type JournalEffect,
  type JournalScope,
} from "../storage/journal.ts";
import { runToolsFor } from "../agent/run-tools.ts";
import { modelFileView, runEditFormat } from "./edit-formats/index.ts";
import { executeHar, type HarCallResult } from "./har/execute.ts";
import type { HarArguments } from "./har/tool.ts";
import { resolveEdit } from "./edit-formats/resolve.ts";
import {
  MAX_FILE_READ_BYTES,
  readFileRange,
  type FileReadRange,
  type FileReadResult,
} from "./file-read.ts";
import {
  searchFileRange,
  validateFileSearchQuery,
  validateFileSearchRange,
  validateFileSearchResultLimit,
} from "./file-search.ts";
import {
  searchWorkspace,
  searchExclusions,
  validateWorkspaceSearch,
  type WorkspaceSearchInput,
  type WorkspaceSearchResult,
} from "./workspace-search.ts";

export interface ManagedFileExecution {
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
  readonly configRevision: string;
}

export interface ManagedFileUserPolicy {
  readonly searchExcludes?: {
    readonly profile?: readonly string[];
    readonly workspace?: readonly string[];
  };
  readonly grants: readonly {
    readonly id: string;
    readonly directory: string;
    readonly operations: readonly ("read" | "edit" | "write")[];
  }[];
}

export interface ManagedFileApprovalRequest {
  readonly approvalBinding: string;
  readonly callId: string;
  readonly execution: ManagedFileExecution;
  readonly grantId: string;
  /** Configured grant that bounds a consent request; revoking it settles the approval. */
  readonly ceilingGrantId?: string;
  readonly path: string;
  readonly workspaceRoot: string;
  /** Set when the file is under a directory the session added to its workspace. */
  readonly addedRoot?: true;
  readonly resourcePath: string;
  readonly resourceIdentity: ManagedFileResourceIdentity;
  readonly journalScope: JournalScope;
  readonly expectedRevision: string;
  readonly replacement: string;
}

interface ManagedFileWriteApprovalBase {
  readonly approvalBinding: string;
  readonly callId: string;
  readonly execution: ManagedFileExecution;
  readonly grantId: string;
  readonly path: string;
  readonly workspaceRoot: string;
  /** Set when the file is under a directory the session added to its workspace. */
  readonly addedRoot?: true;
  readonly resourcePath: string;
  readonly parentIdentity: ManagedFileResourceIdentity;
  readonly journalScope: JournalScope;
  readonly replacement: string;
}

export type ManagedFileWriteApprovalRequest =
  | (ManagedFileWriteApprovalBase & {
      readonly operation: "create";
      readonly expectedRevision: null;
    })
  | (ManagedFileWriteApprovalBase & {
      readonly operation: "replace";
      readonly resourceIdentity: ManagedFileResourceIdentity;
      readonly expectedRevision: string;
    });

/** The part of a change the person kept after reviewing it hunk by hunk. */
export interface ManagedFileSelected {
  /** The whole file text to write instead of the model's replacement. */
  readonly replacement: string;
  /** What was applied and rejected, in words for the model. */
  readonly review: string;
}

export interface ManagedFileWriteApproval {
  readonly approvalId: string;
  readonly approvalBinding: string;
  readonly selected?: ManagedFileSelected;
}

export interface ManagedFileResourceIdentity {
  readonly device: string;
  readonly inode: string;
}

/** Retained by trusted runtime bootstrap; never expose this port to a model or plugin. */
export interface ManagedFileOwnerPort {
  requestRead?(
    request: ManagedFileApprovalRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly approvalId: string } | undefined>;
  requestEdit(
    request: ManagedFileApprovalRequest,
  ): Promise<{ readonly approvalId: string; readonly selected?: ManagedFileSelected } | undefined>;
  requestWrite?(
    request: ManagedFileWriteApprovalRequest,
  ): Promise<ManagedFileWriteApproval | undefined>;
  isRevoked(grantId: string): boolean | Promise<boolean>;
  /** Synchronously checks all supplied IDs against one current owner-authority snapshot. */
  isRevokedNow(...grantIds: readonly string[]): boolean;
}

export interface ManagedSkillSource {
  readonly skillId: string;
  readonly skillDirectory: string;
  readonly sourceFile: string;
  readonly grantId: string;
  readonly directoryIdentity: ManagedFileResourceIdentity;
}

export interface ManagedSkillResources {
  read(input: {
    readonly callId: string;
    readonly skillId: string;
    readonly path: string;
  }): Promise<ManagedFileToolResult>;
}

export interface ManagedFileToolPort {
  readonly skillResources?: ManagedSkillResources;
  workspaceSearch(
    input: WorkspaceSearchInput,
    signal?: AbortSignal,
  ): Promise<ManagedFileToolResult>;
  read(input: {
    readonly callId: string;
    readonly path: string;
    readonly range?: FileReadRange;
  }): Promise<ManagedFileToolResult>;
  search(input: {
    readonly callId: string;
    readonly path: string;
    readonly query: string;
    readonly range: FileReadRange;
    readonly maxResults: number;
  }): Promise<ManagedFileToolResult>;
  edit(input: {
    readonly callId: string;
    readonly path: string;
    readonly expectedRevision: string;
    readonly replacement: string;
  }): Promise<ManagedFileToolResult>;
  /** Queries a HAR capture the user attached; absent where the run may not (child runs). */
  readonly har?: (input: {
    readonly callId: string;
    readonly args: HarArguments;
  }) => Promise<HarCallResult>;
  /** Where a call's result is kept for the saved transcript; the ask and wait tools keep theirs here. */
  readonly originals?: OriginalStore;
  /** Present when the run may ask the person a question (interactive root runs only). */
  readonly askUser?: true;
  readonly write?: (input: {
    readonly callId: string;
    readonly path: string;
    readonly mode: "create" | "replace";
    readonly expectedRevision: string | null;
    readonly content: string;
  }) => Promise<ManagedFileToolResult>;
}

export interface ManagedFileAdmissionSnapshot {
  readonly text: string;
  readonly rootDirectory: string;
  readonly path: string;
  readonly grantId: string;
  readonly identity: ManagedFileResourceIdentity;
}

export type ManagedFileToolResult = ManagedFileResult & {
  readonly skillResource?: {
    readonly skillId: string;
    readonly sourceFile: string;
    readonly resourcePath: string;
  };
};

type ManagedFileResult =
  | WorkspaceSearchResult
  | { readonly status: "expired" }
  | {
      readonly status: "completed";
      readonly operation: "read";
      readonly text: string;
      readonly revision: string;
    }
  | {
      readonly status: "completed";
      readonly operation: "search";
      readonly offset: number;
      readonly requestedBytes: number;
      readonly bytesRead: number;
      readonly matches: readonly number[];
      readonly truncated: boolean;
      readonly diagnostic?: "nul-byte" | "invalid-utf-8";
    }
  | ({
      readonly status: "completed";
      readonly operation: "read-range";
      readonly offset: number;
      readonly requestedBytes: number;
      readonly bytesRead: number;
      readonly eof: boolean;
    } & (
      | { readonly encoding: "utf-8"; readonly text: string }
      | {
          readonly encoding: "binary";
          readonly diagnostic: Extract<FileReadResult, { encoding: "binary" }>["diagnostic"];
        }
    ))
  | {
      readonly status: "completed";
      readonly operation: "edit";
      readonly revision: string;
      readonly review?: string;
    }
  | { readonly status: "rejected"; readonly reason: string }
  | {
      readonly status: "completed";
      readonly operation: "write";
      readonly mode: "create" | "replace";
      readonly revision: string;
      readonly review?: string;
    }
  | {
      readonly status: "denied";
      readonly reason: "policy" | "revoked" | "approval" | "exists" | "missing";
    }
  | { readonly status: "stale"; readonly revision: string }
  | {
      readonly status: "reconcile";
      readonly reason: "result-unavailable" | "prior-effect" | "outcome-unknown";
      readonly recovery?: string;
    };

// Internal runtime checks are not an OS boundary against arbitrary same-account software.

interface PermissionGrant {
  readonly id: string;
  readonly directory: string;
  readonly operations: ReadonlySet<"read" | "edit" | "write">;
}

function permissionGrants(root: string, policy: ManagedFileUserPolicy): readonly PermissionGrant[] {
  return Object.freeze(
    policy.grants.map((grant) => {
      const id = nonEmptyText(grant.id, "permission grant id");
      const directoryParts = relativeParts(grant.directory, "permission directory", true);
      const directory = resolve(root, ...directoryParts);
      if (!inside(root, directory))
        throw new TypeError("permission directory must stay inside the managed root");
      const operations = new Set(grant.operations);
      if (
        operations.size === 0 ||
        [...operations].some((op) => op !== "read" && op !== "edit" && op !== "write")
      ) {
        throw new TypeError("permission grant must name supported file operations");
      }
      return Object.freeze({ id, directory, operations });
    }),
  );
}

async function ownerIsRevoked(
  owner: ManagedFileOwnerPort,
  ...ids: readonly string[]
): Promise<boolean> {
  try {
    for (const id of ids) if (await owner.isRevoked(id)) return true;
    return false;
  } catch {
    return true;
  }
}

function ownerHasCurrentAuthority(owner: ManagedFileOwnerPort, ...ids: readonly string[]): boolean {
  try {
    return !owner.isRevokedNow(...ids);
  } catch {
    return false;
  }
}

interface FileSnapshot {
  readonly bytes: Buffer;
  readonly revision: string;
  readonly mode: number;
  readonly identity: ManagedFileResourceIdentity;
}

const REVISION = /^sha256:[0-9a-f]{64}$/u;
const SEARCH_OPERATION_KEYS = [
  "kind",
  "workspaceRoot",
  "resourcePath",
  "path",
  "resourceDevice",
  "resourceInode",
  "profileId",
  "runId",
  "generation",
  "configRevision",
  "journalRuntimeId",
  "journalHistoryId",
  "journalSessionId",
  "journalClientId",
  "journalSubmissionId",
  "grantId",
  "query",
  "offset",
  "length",
  "maxResults",
] as const;
const SEARCH_RESULT_KEYS = [
  "status",
  "operation",
  "offset",
  "requestedBytes",
  "bytesRead",
  "matches",
  "truncated",
] as const;
// ponytail: per-path in-process locks; cross-process fencing needs an OS-supported primitive.
const WRITE_TAILS = new Map<string, Promise<void>>();

class RevokedManagedFileError extends Error {}

class ExistingManagedFileError extends Error {}

class ChangedManagedFileParentError extends Error {}

class StaleManagedFileError extends Error {
  readonly revision: string;

  constructor(revision: string) {
    super("managed file changed before replacement");
    this.revision = revision;
  }
}

function nonEmptyText(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value.includes("\0")
  ) {
    throw new TypeError(`${label} must be a non-empty string up to 256 characters`);
  }
  return value;
}

function hasOnlyKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key)) &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function validateManagedFileReadRange(value: unknown): FileReadRange {
  if (!hasOnlyKeys(value, ["offset", "length"]))
    throw new TypeError("file read range contains missing or unsupported fields");
  const offset = value["offset"];
  const length = value["length"];
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > MAX_FILE_READ_BYTES ||
    !Number.isSafeInteger(offset + length)
  )
    throw new RangeError("file read range requires a non-negative safe offset and 1–65536 bytes");
  return Object.freeze({ offset, length });
}

function relativeParts(value: unknown, label: string, allowRoot = false): readonly string[] {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    isAbsolute(value)
  ) {
    throw new TypeError(`${label} must be a relative path`);
  }
  if (allowRoot && (value === "." || value === "./")) return [];
  const parts = value.split(/[\\/]/u);
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new TypeError(`${label} must not contain empty, dot, or parent segments`);
  }
  return parts;
}

function inside(parent: string, child: string): boolean {
  const childRelative = relative(parent, child);
  return (
    childRelative === "" ||
    (childRelative !== ".." && !childRelative.startsWith(`..${sep}`) && !isAbsolute(childRelative))
  );
}

function digest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function executionSnapshot(value: ManagedFileExecution): ManagedFileExecution {
  return Object.freeze({
    profileId: nonEmptyText(value.profileId, "profile id"),
    runId: nonEmptyText(value.runId, "run id"),
    generation: nonEmptyText(value.generation, "generation"),
    configRevision: nonEmptyText(value.configRevision, "configuration revision"),
  });
}

function journalScopeSnapshot(value: JournalScope): JournalScope {
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: nonEmptyText(value.identity.runtimeId, "runtime id"),
      historyId: nonEmptyText(value.identity.historyId, "history id"),
      sessionId: nonEmptyText(value.identity.sessionId, "session id"),
    }),
    clientId: nonEmptyText(value.clientId, "client id"),
    submissionId: nonEmptyText(value.submissionId, "submission id"),
  });
}

function filePath(
  root: string,
  value: unknown,
): { readonly path: string; readonly relativePath: string } {
  const parts = relativeParts(value, "file path");
  const path = resolve(root, ...parts);
  if (!inside(root, path) || path === root)
    throw new TypeError("file path must stay inside the managed root");
  return { path, relativePath: parts.join("/") };
}

function validateCall(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!hasOnlyKeys(input, keys)) {
    throw new TypeError("file tool arguments contain missing or unsupported fields");
  }
  return input;
}

async function checkPathComponents(root: string, target: string): Promise<void> {
  const parts = relative(root, target).split(sep);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new TypeError("managed file tools do not follow symlinks");
    if (index < parts.length - 1 && !info.isDirectory()) {
      throw new TypeError("managed file path parent is not a directory");
    }
  }
}

function resourceIdentity(value: {
  readonly dev: bigint;
  readonly ino: bigint;
}): ManagedFileResourceIdentity {
  return Object.freeze({ device: String(value.dev), inode: String(value.ino) });
}

function sameResource(
  left: ManagedFileResourceIdentity,
  right: ManagedFileResourceIdentity,
): boolean {
  return left.device === right.device && left.inode === right.inode;
}

// Different path spellings can resolve to one file, so existing-target writes lock by identity.
function resourceLockKey(identity: ManagedFileResourceIdentity): string {
  return JSON.stringify(["resource", identity.device, identity.inode]);
}

function pathLockKey(path: string): string {
  return JSON.stringify(["path", path]);
}

function hasNodeErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function identifyResource(root: string, path: string): Promise<ManagedFileResourceIdentity> {
  await checkPathComponents(root, path);
  const stats = await lstat(path, { bigint: true });
  if (!stats.isFile()) throw new TypeError("managed file tools support regular files only");
  return resourceIdentity(stats);
}

async function identifyParentDirectory(
  root: string,
  path: string,
): Promise<ManagedFileResourceIdentity> {
  const parent = dirname(path);
  await checkPathComponents(root, parent);
  const stats = await lstat(parent, { bigint: true });
  if (!stats.isDirectory()) throw new TypeError("managed file parent must be a directory");
  return resourceIdentity(stats);
}

async function targetExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (hasNodeErrorCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function readSnapshot(
  root: string,
  path: string,
  requireNonBlockingOpen = false,
): Promise<FileSnapshot> {
  await checkPathComponents(root, path);
  if (requireNonBlockingOpen && (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)) {
    throw new Error("safe managed file open is unavailable");
  }
  const initialPath = requireNonBlockingOpen ? await lstat(path, { bigint: true }) : undefined;
  if (initialPath && (!initialPath.isFile() || initialPath.isSymbolicLink())) {
    throw new TypeError("managed file tools support regular files only");
  }
  const flags =
    constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) |
    (requireNonBlockingOpen ? (constants.O_NONBLOCK ?? 0) : 0);
  const handle = await open(path, flags);
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      (initialPath !== undefined &&
        (before.dev !== initialPath.dev || before.ino !== initialPath.ino))
    ) {
      throw new TypeError("managed file tools support regular files only");
    }
    if (before.size > BigInt(MAX_FILE_READ_BYTES)) {
      throw new RangeError(`managed file must not exceed ${MAX_FILE_READ_BYTES} bytes`);
    }
    if (before.size > BigInt(Number.MAX_SAFE_INTEGER))
      throw new RangeError("managed file is too large");
    const result = await readFileRange(handle, { offset: 0, length: Number(before.size) });
    const after = await handle.stat({ bigint: true });
    if (
      result.encoding !== "utf-8" ||
      result.bytesRead !== Number(before.size) ||
      before.size !== after.size ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error("managed file changed during read or is not valid UTF-8");
    }
    if (requireNonBlockingOpen) {
      const afterPath = await lstat(path, { bigint: true });
      if (
        !afterPath.isFile() ||
        afterPath.dev !== before.dev ||
        afterPath.ino !== before.ino ||
        afterPath.size !== before.size ||
        afterPath.mtimeNs !== before.mtimeNs ||
        afterPath.ctimeNs !== before.ctimeNs
      ) {
        throw new Error("managed file changed during read");
      }
    }
    return {
      bytes: result.bytes,
      revision: digest(result.bytes),
      mode: Number(before.mode & 0o777n),
      identity: resourceIdentity(before),
    };
  } finally {
    await handle.close();
  }
}

/** Captures one permitted input without journaling it as a tool/effect receipt. */
export async function captureManagedFileSnapshotForAdmission(input: {
  readonly root: string;
  readonly path: string;
  readonly grantId: string;
  readonly grantDirectory: string;
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
}): Promise<ManagedFileAdmissionSnapshot> {
  const root = await realpath(input.root);
  const rootBefore = await lstat(root, { bigint: true });
  if (!rootBefore.isDirectory() || rootBefore.isSymbolicLink()) {
    throw new TypeError("managed file root must be a real directory");
  }
  const grants = permissionGrants(root, input.policy);
  const grantDirectoryParts = relativeParts(input.grantDirectory, "permission directory", true);
  const grantDirectory = resolve(root, ...grantDirectoryParts);
  const resource = filePath(root, input.path);
  const grant = grants.find(
    (candidate) =>
      candidate.id === input.grantId &&
      candidate.directory === grantDirectory &&
      candidate.operations.has("read") &&
      inside(candidate.directory, resource.path),
  );
  if (!grant) throw new TypeError("selected Skill file is not covered by a read grant");
  if (
    (await ownerIsRevoked(input.owner, grant.id)) ||
    !ownerHasCurrentAuthority(input.owner, grant.id)
  ) {
    throw new Error("selected Skill file read grant is revoked");
  }

  const snapshot = await readSnapshot(root, resource.path, true);
  const rootAfter = await lstat(root, { bigint: true });
  if (
    !rootAfter.isDirectory() ||
    rootAfter.isSymbolicLink() ||
    rootBefore.dev !== rootAfter.dev ||
    rootBefore.ino !== rootAfter.ino ||
    (await ownerIsRevoked(input.owner, grant.id)) ||
    !ownerHasCurrentAuthority(input.owner, grant.id)
  ) {
    throw new Error("selected Skill file read authority changed during capture");
  }
  return Object.freeze({
    text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes),
    rootDirectory: grant.directory,
    path: resource.path,
    grantId: grant.id,
    identity: snapshot.identity,
  });
}

function checkText(value: unknown): { readonly text: string; readonly bytes: Buffer } {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new TypeError("replacement must be NUL-free UTF-8 text");
  }
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > MAX_FILE_READ_BYTES) {
    throw new RangeError(`replacement must not exceed ${MAX_FILE_READ_BYTES} bytes`);
  }
  if (new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !== value) {
    throw new TypeError("replacement must be well-formed UTF-8 text");
  }
  return { text: value, bytes };
}

function operationIdentity(input: {
  readonly root: string;
  readonly resource: { readonly path: string; readonly relativePath: string };
  readonly identity: ManagedFileResourceIdentity;
  readonly execution: ManagedFileExecution;
  readonly scope: JournalScope;
  readonly grantId: string;
}): ControlObject {
  return {
    workspaceRoot: input.root,
    resourcePath: input.resource.path,
    path: input.resource.relativePath,
    resourceDevice: input.identity.device,
    resourceInode: input.identity.inode,
    profileId: input.execution.profileId,
    runId: input.execution.runId,
    generation: input.execution.generation,
    configRevision: input.execution.configRevision,
    journalRuntimeId: input.scope.identity.runtimeId,
    journalHistoryId: input.scope.identity.historyId,
    journalSessionId: input.scope.identity.sessionId,
    journalClientId: input.scope.clientId,
    journalSubmissionId: input.scope.submissionId,
    grantId: input.grantId,
  };
}

function priorEffect(
  result: Awaited<ReturnType<Journal["recordIntent"]>>,
): ManagedFileToolResult | undefined {
  if (result.created) return undefined;
  const effect = result.effect;
  if (!effect) return { status: "reconcile", reason: "prior-effect" };
  return {
    status: "reconcile",
    reason: effect.recovery === "outcome-unknown" ? "outcome-unknown" : "prior-effect",
    recovery: effect.recovery,
  };
}

function controlObject(value: unknown): ControlObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ControlObject)
    : undefined;
}

function storedSearchResult(
  value: ControlValue | undefined,
  input: {
    readonly root: string;
    readonly resource: { readonly path: string; readonly relativePath: string };
    readonly execution: ManagedFileExecution;
    readonly scope: JournalScope;
    readonly grantId: string;
    readonly query: string;
    readonly range: FileReadRange;
    readonly maxResults: number;
  },
):
  | {
      readonly operation: ControlObject;
      readonly result: Extract<
        ManagedFileToolResult,
        { readonly operation: "search" } | { readonly status: "expired" }
      >;
    }
  | undefined {
  const original = controlObject(value);
  if (!original || !hasOnlyKeys(original, ["operation", "result"])) return undefined;
  const operation = controlObject(original["operation"]);
  if (
    !operation ||
    !hasOnlyKeys(
      operation,
      operation["diagnoseEncoding"] === true
        ? [...SEARCH_OPERATION_KEYS, "diagnoseEncoding"]
        : SEARCH_OPERATION_KEYS,
    ) ||
    operation["kind"] !== "managed-file-search" ||
    operation["resourcePath"] !== input.resource.path ||
    operation["path"] !== input.resource.relativePath ||
    operation["workspaceRoot"] !== input.root ||
    operation["profileId"] !== input.execution.profileId ||
    operation["runId"] !== input.execution.runId ||
    operation["generation"] !== input.execution.generation ||
    operation["configRevision"] !== input.execution.configRevision ||
    operation["journalRuntimeId"] !== input.scope.identity.runtimeId ||
    operation["journalHistoryId"] !== input.scope.identity.historyId ||
    operation["journalSessionId"] !== input.scope.identity.sessionId ||
    operation["journalClientId"] !== input.scope.clientId ||
    operation["journalSubmissionId"] !== input.scope.submissionId ||
    operation["grantId"] !== input.grantId ||
    operation["query"] !== input.query ||
    operation["offset"] !== input.range.offset ||
    operation["length"] !== input.range.length ||
    operation["maxResults"] !== input.maxResults ||
    typeof operation["resourceDevice"] !== "string" ||
    operation["resourceDevice"].length === 0 ||
    typeof operation["resourceInode"] !== "string" ||
    operation["resourceInode"].length === 0
  ) {
    return undefined;
  }
  const stored = controlObject(original["result"]);
  if (isExpiredOriginal(value)) return { operation, result: { status: "expired" } };
  if (
    !stored ||
    !hasOnlyKeys(
      stored,
      stored["diagnostic"] === undefined
        ? SEARCH_RESULT_KEYS
        : [...SEARCH_RESULT_KEYS, "diagnostic"],
    ) ||
    stored["status"] !== "completed" ||
    stored["operation"] !== "search" ||
    stored["offset"] !== input.range.offset ||
    stored["requestedBytes"] !== input.range.length
  ) {
    return undefined;
  }
  const bytesRead = stored["bytesRead"];
  const matches = stored["matches"];
  const truncated = stored["truncated"];
  if (
    typeof bytesRead !== "number" ||
    !Number.isSafeInteger(bytesRead) ||
    bytesRead < 0 ||
    bytesRead > input.range.length ||
    !Array.isArray(matches) ||
    matches.length > input.maxResults ||
    matches.some(
      (match) =>
        typeof match !== "number" ||
        !Number.isSafeInteger(match) ||
        match < input.range.offset ||
        match >= input.range.offset + bytesRead,
    ) ||
    (stored["diagnostic"] !== undefined &&
      (operation["diagnoseEncoding"] !== true ||
        (stored["diagnostic"] !== "nul-byte" && stored["diagnostic"] !== "invalid-utf-8") ||
        matches.length !== 0)) ||
    typeof truncated !== "boolean"
  ) {
    return undefined;
  }
  return {
    operation,
    result: {
      status: "completed",
      operation: "search",
      offset: input.range.offset,
      requestedBytes: input.range.length,
      bytesRead,
      matches: Object.freeze([...matches]) as readonly number[],
      truncated,
      ...(stored["diagnostic"] === "nul-byte" || stored["diagnostic"] === "invalid-utf-8"
        ? { diagnostic: stored["diagnostic"] }
        : {}),
    },
  };
}

function retainedReadGrant(
  input: {
    readonly root: string;
    readonly policy: ManagedFileUserPolicy;
    readonly effect: JournalEffect;
  },
  grantId: string,
  path: string,
): PermissionGrant | undefined {
  const consentId = `consent:${digest(Buffer.from(JSON.stringify(["read", input.effect.effectId, path])))}`;
  return permissionGrants(input.root, input.policy).find(
    (grant) =>
      (grant.id === grantId || grantId === consentId) &&
      grant.operations.has("read") &&
      inside(grant.directory, path),
  );
}

/** Validates retained data against its receipt and the current configured read grant. */
export function retainedSearchOriginal(input: {
  readonly value: ControlValue;
  readonly effect: JournalEffect;
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly root: string;
  readonly policy: ManagedFileUserPolicy;
}): { readonly operation: ControlObject; readonly grantId: string } | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    if (!operation || !matchesJournalOperation(input.effect, operation)) return undefined;
    const grantId = nonEmptyText(operation["grantId"], "permission grant id");
    const resource = filePath(input.root, operation["path"]);
    const grant = retainedReadGrant(input, grantId, resource.path);
    if (!grant) return undefined;
    const execution = executionSnapshot({
      profileId: input.profileId,
      runId: nonEmptyText(operation["runId"], "run id"),
      generation: nonEmptyText(operation["generation"], "generation"),
      configRevision: nonEmptyText(operation["configRevision"], "configuration revision"),
    });
    const query = operation["query"];
    validateFileSearchQuery(query);
    if (typeof query !== "string") return undefined;
    const range = validateFileSearchRange({
      offset: operation["offset"],
      length: operation["length"],
    });
    if (
      range.length >
      (operation["diagnoseEncoding"] === true ? 8 * 1024 * 1024 : MAX_FILE_READ_BYTES)
    )
      return undefined;
    const maxResults = validateFileSearchResultLimit(operation["maxResults"]);
    const stored = storedSearchResult(input.value, {
      root: input.root,
      resource,
      execution,
      scope: input.scope,
      grantId,
      query,
      range,
      maxResults,
    });
    return stored ? { operation: stored.operation, grantId: grant.id } : undefined;
  } catch {
    return undefined;
  }
}

/** Workspace captures are authorized by all their completed file-search receipts. */
export function retainedWorkspaceSearchOriginal(
  input: Parameters<typeof retainedSearchOriginal>[0],
): ControlObject | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    const execution = controlObject(operation?.["execution"]);
    const result = controlObject(original?.["result"]);
    if (
      !operation ||
      operation["kind"] !== "managed-workspace-search" ||
      !matchesJournalOperation(input.effect, operation) ||
      operation["root"] !== input.root ||
      execution?.["profileId"] !== input.profileId
    )
      return undefined;
    validateWorkspaceSearch(operation["request"] as unknown as WorkspaceSearchInput);
    const request = operation["request"] as unknown as WorkspaceSearchInput;
    if (
      request.callId !== input.effect.effectId ||
      (!isExpiredOriginal(input.value) &&
        (!result || result["status"] !== "completed" || result["operation"] !== "workspace-search"))
    )
      return undefined;
    return operation;
  } catch {
    return undefined;
  }
}

/** Accepts only ordinary captured UTF-8 reads bound to the current session and read grant. */
export function retainedFileReadOriginal(
  input: Parameters<typeof retainedSearchOriginal>[0],
): { readonly operation: ControlObject; readonly grantId: string } | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    const result = controlObject(original?.["result"]);
    if (
      !original ||
      !hasOnlyKeys(original, ["operation", "result"]) ||
      !operation ||
      !result ||
      !matchesJournalOperation(input.effect, operation)
    )
      return undefined;
    const ranged = operation["kind"] === "managed-file-read-range";
    if (!ranged && operation["kind"] !== "managed-file-read") return undefined;
    const keys = SEARCH_OPERATION_KEYS.filter(
      (key) =>
        key !== "query" &&
        key !== "maxResults" &&
        (ranged || (key !== "offset" && key !== "length")),
    );
    if (!hasOnlyKeys(operation, keys)) return undefined;
    const grantId = nonEmptyText(operation["grantId"], "permission grant id");
    const resource = filePath(input.root, operation["path"]);
    const grant = retainedReadGrant(input, grantId, resource.path);
    if (!grant) return undefined;
    const execution = executionSnapshot({
      profileId: input.profileId,
      runId: nonEmptyText(operation["runId"], "run id"),
      generation: nonEmptyText(operation["generation"], "generation"),
      configRevision: nonEmptyText(operation["configRevision"], "configuration revision"),
    });
    const identity = {
      device: nonEmptyText(operation["resourceDevice"], "resource device"),
      inode: nonEmptyText(operation["resourceInode"], "resource inode"),
    };
    const expected = operationIdentity({
      root: input.root,
      resource,
      identity,
      execution,
      scope: input.scope,
      grantId,
    });
    if (Object.entries(expected).some(([key, value]) => operation[key] !== value)) return undefined;
    if (isExpiredOriginal(input.value)) return { operation, grantId: grant.id };
    if (result["status"] !== "completed" || typeof result["text"] !== "string") return undefined;
    const bytes = Buffer.from(result["text"], "utf8");
    if (
      bytes.length > MAX_FILE_READ_BYTES ||
      bytes.includes(0) ||
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !== result["text"]
    )
      return undefined;
    if (ranged) {
      const range = validateManagedFileReadRange({
        offset: operation["offset"],
        length: operation["length"],
      });
      if (
        !hasOnlyKeys(result, [
          "status",
          "operation",
          "offset",
          "requestedBytes",
          "bytesRead",
          "eof",
          "encoding",
          "text",
        ]) ||
        result["operation"] !== "read-range" ||
        result["encoding"] !== "utf-8" ||
        result["offset"] !== range.offset ||
        result["requestedBytes"] !== range.length ||
        result["bytesRead"] !== bytes.length ||
        bytes.length > range.length ||
        typeof result["eof"] !== "boolean" ||
        (bytes.length < range.length && !result["eof"])
      )
        return undefined;
    } else if (
      !hasOnlyKeys(result, ["status", "operation", "text", "revision"]) ||
      result["operation"] !== "read" ||
      result["revision"] !== digest(bytes)
    )
      return undefined;
    return { operation, grantId: grant.id };
  } catch {
    return undefined;
  }
}

/** Edit originals remain receipt-bound and require the current edit grant. */
export function retainedFileEditOriginal(
  input: Parameters<typeof retainedSearchOriginal>[0],
): { readonly operation: ControlObject; readonly grantId: string } | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    const result = controlObject(original?.["result"]);
    if (
      !operation ||
      operation["kind"] !== "managed-file-edit" ||
      !matchesJournalOperation(input.effect, operation)
    )
      return undefined;
    const grantId = nonEmptyText(operation["grantId"], "permission grant id");
    const resource = filePath(input.root, operation["path"]);
    const consentId = `consent:${digest(Buffer.from(JSON.stringify(["edit", input.effect.effectId, resource.path])))}`;
    const grant = permissionGrants(input.root, input.policy).find(
      (candidate) =>
        (candidate.id === grantId || grantId === consentId) &&
        candidate.operations.has("edit") &&
        inside(candidate.directory, resource.path),
    );
    if (!grant) return undefined;
    const expected = operationIdentity({
      root: input.root,
      resource,
      identity: {
        device: nonEmptyText(operation["resourceDevice"], "resource device"),
        inode: nonEmptyText(operation["resourceInode"], "resource inode"),
      },
      execution: executionSnapshot({
        profileId: input.profileId,
        runId: nonEmptyText(operation["runId"], "run id"),
        generation: nonEmptyText(operation["generation"], "generation"),
        configRevision: nonEmptyText(operation["configRevision"], "configuration revision"),
      }),
      scope: input.scope,
      grantId,
    });
    if (Object.entries(expected).some(([key, value]) => operation[key] !== value)) return undefined;
    if (
      !isExpiredOriginal(input.value) &&
      (!result ||
        result["status"] !== "completed" ||
        result["operation"] !== "edit" ||
        typeof result["diff"] !== "string")
    )
      return undefined;
    return { operation, grantId: grant.id };
  } catch {
    return undefined;
  }
}

async function reuseStoredSearchResult(input: {
  readonly originalStore: OriginalStore;
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly effect: JournalEffect;
  readonly callId: string;
  readonly root: string;
  readonly resource: { readonly path: string; readonly relativePath: string };
  readonly execution: ManagedFileExecution;
  readonly grantId: string;
  readonly query: string;
  readonly range: FileReadRange;
  readonly maxResults: number;
}): Promise<ManagedFileToolResult | undefined> {
  const original = await input.originalStore.read(input.effect);
  if (original === undefined) return undefined;
  const stored = storedSearchResult(original, input);
  if (!stored) {
    throw new JournalConflictError("effect identity was already recorded with different content");
  }
  const intent = await input.journal.recordIntent(input.scope, input.callId, stored.operation);
  if (
    intent.created ||
    !intent.effect ||
    intent.effect.operationDigest !== input.effect.operationDigest
  ) {
    return undefined;
  }
  return stored.result;
}

async function cleanup(path: string | undefined): Promise<void> {
  if (path) await unlink(path).catch(() => undefined);
}

export interface ManagedFileToolsInput {
  readonly root: string;
  readonly execution: ManagedFileExecution;
  readonly scope: JournalScope;
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
  readonly journal: Journal;
  readonly originalStore?: OriginalStore;
  readonly skillSources?: readonly ManagedSkillSource[];
  readonly askUser?: boolean;
  /**
   * The root is a directory the session added, not the workspace: persistent consent is by
   * workspace-relative path, so an added root's consent path is absolute and matches no stored
   * grant (its calls always ask).
   */
  readonly addedRoot?: boolean;
  readonly consent?: {
    readonly enforcement: GrantEnforcement;
    readonly authority: AuthoritySnapshot;
  };
}

export async function createManagedFileTools(
  input: ManagedFileToolsInput,
): Promise<ManagedFileToolPort> {
  const options = input;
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
    const base =
      required ??
      grants.find((grant) => grant.operations.has(operation) && inside(grant.directory, path));
    if (!base || !consent) return base;
    const id = `consent:${digest(Buffer.from(JSON.stringify([operation, callId, path])))}`;
    consentGrants.set(id, {
      base,
      operation,
      path: options.addedRoot ? path : relative(root, path).split(sep).join("/"),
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
  const approve = async <T extends { readonly approvalId: string }>(
    id: string,
    request: () => Promise<T | undefined>,
    remembered: () => T,
    binding: string,
  ): Promise<T | undefined> => {
    if (!consent) return request();
    const resource = consentGrants.get(id);
    if (!resource || !consentCurrent(id)) return undefined;
    const persistent = consent.enforcement.match(execution.profileId, consent.authority, {
      family: "file",
      operation: resource.operation,
      path: resource.path,
    });
    if (persistent) {
      claims.set(id, persistent);
      return remembered();
    }
    const response = await request();
    if (!response) return undefined;
    const claim = await consent.enforcement.approved(
      execution.profileId,
      consent.authority,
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

  const withWriteLock = async <T>(key: string, action: () => Promise<T>): Promise<T> => {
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
  };

  const replace = async (
    path: string,
    snapshot: FileSnapshot,
    bytes: Buffer,
    stillAllowed: () => Promise<boolean>,
    currentAuthority: () => boolean,
  ): Promise<{ readonly revision: string; readonly revokedAfterCommit: boolean }> => {
    // Same-directory rename is atomic where supported; Node has no conditional replace primitive, so an external writer can race the final check.
    const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    let created = false;
    try {
      await checkPathComponents(root, path);
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        snapshot.mode,
      );
      created = true;
      try {
        if (!(await stillAllowed())) throw new RevokedManagedFileError();
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const latest = await readSnapshot(root, path);
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      if (
        !sameResource(latest.identity, snapshot.identity) ||
        latest.revision !== snapshot.revision
      ) {
        throw new StaleManagedFileError(latest.revision);
      }
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      if (!currentAuthority()) throw new RevokedManagedFileError();
      await rename(temporary, path);
      created = false;
      return { revision: digest(bytes), revokedAfterCommit: !(await stillAllowed()) };
    } finally {
      if (created) await cleanup(temporary);
    }
  };

  const create = async (
    path: string,
    expectedParent: ManagedFileResourceIdentity,
    bytes: Buffer,
    stillAllowed: () => Promise<boolean>,
    currentAuthority: () => boolean,
  ): Promise<{ readonly revision: string; readonly revokedAfterCommit: boolean }> => {
    const parent = dirname(path);
    const temporary = join(parent, `.${basename(path)}.${randomUUID()}.tmp`);
    let temporaryExists = false;
    try {
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const parentIdentity = await identifyParentDirectory(root, path);
      if (!sameResource(parentIdentity, expectedParent)) throw new ChangedManagedFileParentError();
      if (await targetExists(path)) throw new ExistingManagedFileError();

      const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o666,
      );
      temporaryExists = true;
      try {
        if (!(await stillAllowed())) throw new RevokedManagedFileError();
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }

      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const latestParent = await identifyParentDirectory(root, path);
      if (!sameResource(latestParent, expectedParent)) throw new ChangedManagedFileParentError();
      if (await targetExists(path)) throw new ExistingManagedFileError();
      if (!currentAuthority()) throw new RevokedManagedFileError();
      try {
        await link(temporary, path);
      } catch (error) {
        if (hasNodeErrorCode(error, "EEXIST")) throw new ExistingManagedFileError();
        throw error;
      }
      await cleanup(temporary);
      temporaryExists = false;
      return { revision: digest(bytes), revokedAfterCommit: !(await stillAllowed()) };
    } finally {
      if (temporaryExists) await cleanup(temporary);
    }
  };

  const write = async (untrustedInput: {
    readonly callId: string;
    readonly path: string;
    readonly mode: "create" | "replace";
    readonly expectedRevision: string | null;
    readonly content: string;
  }): Promise<ManagedFileToolResult> => {
    const args = validateCall(untrustedInput, [
      "callId",
      "path",
      "mode",
      "expectedRevision",
      "content",
    ]);
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    let mode: "create" | "replace";
    let expectedRevision: string | null;
    if (args["mode"] === "create" && args["expectedRevision"] === null) {
      mode = "create";
      expectedRevision = null;
    } else if (
      args["mode"] === "replace" &&
      typeof args["expectedRevision"] === "string" &&
      REVISION.test(args["expectedRevision"])
    ) {
      mode = "replace";
      expectedRevision = args["expectedRevision"];
    } else {
      throw new TypeError("file write mode and expected revision do not match");
    }
    const content = checkText(args["content"]);
    const grant = grantFor("write", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" } as const;
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const requestWrite = options.owner.requestWrite?.bind(options.owner);
    if (!requestWrite) return { status: "denied", reason: "approval" } as const;
    let lockIdentity: ManagedFileResourceIdentity | undefined;
    if (mode === "replace") {
      if (!(await targetExists(resource.path)))
        return { status: "denied", reason: "missing" } as const;
      lockIdentity = await identifyResource(root, resource.path);
      if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    }
    const writeLockKey =
      lockIdentity === undefined ? pathLockKey(resource.path) : resourceLockKey(lockIdentity);
    const contentDigest = digest(content.bytes);
    const signature = digest(
      Buffer.from(
        JSON.stringify({
          callId,
          workspaceRoot: root,
          resourcePath: resource.path,
          relativePath: resource.relativePath,
          mode,
          expectedRevision,
          contentDigest,
          execution,
          journalScope: scope,
          grantId: grant.id,
        }),
      ),
    );
    return withCall(callId, signature, () =>
      withWriteLock(writeLockKey, async () => {
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        const parentIdentity = await identifyParentDirectory(root, resource.path);
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        let snapshot: FileSnapshot | undefined;

        const operation: ControlObject = {
          kind: "managed-file-write",
          workspaceRoot: root,
          resourcePath: resource.path,
          path: resource.relativePath,
          parentDevice: parentIdentity.device,
          parentInode: parentIdentity.inode,
          profileId: execution.profileId,
          runId: execution.runId,
          generation: execution.generation,
          configRevision: execution.configRevision,
          journalRuntimeId: scope.identity.runtimeId,
          journalHistoryId: scope.identity.historyId,
          journalSessionId: scope.identity.sessionId,
          journalClientId: scope.clientId,
          journalSubmissionId: scope.submissionId,
          grantId: grant.id,
          mode,
          expectedRevision,
          contentDigest,
        };
        const intent = await inputJournalIntent(options.journal, scope, callId, operation);
        const prior = priorEffect(intent);
        if (prior) return prior;
        if (await revoked(grant.id))
          return cancelWrite(callId, { status: "denied", reason: "revoked" });

        if (mode === "create") {
          if (await targetExists(resource.path))
            return cancelWrite(callId, { status: "denied", reason: "exists" });
        } else {
          if (!(await targetExists(resource.path)))
            return cancelWrite(callId, { status: "denied", reason: "missing" });
          if (await revoked(grant.id))
            return cancelWrite(callId, { status: "denied", reason: "revoked" });
          if (!lockIdentity) throw new TypeError("replacement target identity is unavailable");
          snapshot = await readSnapshot(root, resource.path);
          if (
            !sameResource(snapshot.identity, lockIdentity) ||
            snapshot.revision !== expectedRevision
          ) {
            return cancelWrite(callId, { status: "stale", revision: snapshot.revision });
          }
        }

        const approvalBinding = digest(
          Buffer.from(
            JSON.stringify({
              callId,
              operation,
              ...(snapshot === undefined ? {} : { resourceIdentity: snapshot.identity }),
            }),
          ),
        );

        let approvalRequest: ManagedFileWriteApprovalRequest;
        if (mode === "create") {
          approvalRequest = Object.freeze({
            operation: "create",
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            parentIdentity,
            journalScope: scope,
            expectedRevision: null,
            replacement: content.text,
          });
        } else {
          if (!snapshot || typeof expectedRevision !== "string") {
            throw new TypeError("replacement target snapshot is unavailable");
          }
          approvalRequest = Object.freeze({
            operation: "replace",
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            parentIdentity,
            resourceIdentity: snapshot.identity,
            journalScope: scope,
            expectedRevision,
            replacement: content.text,
          });
        }
        let approval: ManagedFileWriteApproval | undefined;
        try {
          approval = await approve(
            grant.id,
            () => requestWrite(approvalRequest),
            () => ({
              approvalId: grant.id,
              approvalBinding,
            }),
            approvalBinding,
          );
        } catch {
          return cancelWrite(callId, { status: "denied", reason: "approval" });
        }
        if (
          !approval ||
          typeof approval.approvalId !== "string" ||
          approval.approvalId.length === 0 ||
          approval.approvalBinding !== approvalBinding
        ) {
          return cancelWrite(callId, { status: "denied", reason: "approval" });
        }
        try {
          nonEmptyText(approval.approvalId, "approval id");
        } catch {
          return cancelWrite(callId, { status: "denied", reason: "approval" });
        }
        if (await revoked(grant.id, approval.approvalId))
          return cancelWrite(callId, { status: "denied", reason: "revoked" });

        const approvalId = approval.approvalId;

        try {
          const latestParent = await identifyParentDirectory(root, resource.path);
          if (!sameResource(latestParent, parentIdentity))
            return cancelWrite(callId, { status: "denied", reason: "approval" });
          if (mode === "create") {
            if (await targetExists(resource.path))
              return cancelWrite(callId, { status: "denied", reason: "exists" });
          } else {
            if (!snapshot) throw new TypeError("replacement target snapshot is unavailable");
            const latest = await readSnapshot(root, resource.path);
            if (
              !sameResource(latest.identity, snapshot.identity) ||
              latest.revision !== expectedRevision
            ) {
              return cancelWrite(callId, { status: "stale", revision: latest.revision });
            }
          }
          const active = async () => !(await revoked(grant.id, approvalId));
          let written: { readonly revision: string; readonly revokedAfterCommit: boolean };
          if (mode === "create") {
            written = await create(resource.path, parentIdentity, content.bytes, active, () =>
              hasCurrentAuthority(grant.id, approvalId),
            );
          } else {
            if (!snapshot) throw new TypeError("replacement target snapshot is unavailable");
            // A hunk-by-hunk review wrote its own text; it is checked like the model's.
            const final =
              approval.selected === undefined ? content : checkText(approval.selected.replacement);
            written = await replace(resource.path, snapshot, final.bytes, active, () =>
              hasCurrentAuthority(grant.id, approvalId),
            );
          }
          if (!(await finish(options.journal, scope, callId, "completed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          if (written.revokedAfterCommit || !(await active())) {
            return { status: "reconcile", reason: "prior-effect" };
          }
          return {
            status: "completed",
            operation: "write",
            mode,
            revision: written.revision,
            ...(mode === "replace" && approval.selected !== undefined
              ? { review: approval.selected.review }
              : {}),
          } as const;
        } catch (error) {
          if (error instanceof ExistingManagedFileError) {
            return cancelWrite(callId, { status: "denied", reason: "exists" });
          }
          if (error instanceof ChangedManagedFileParentError) {
            return cancelWrite(callId, { status: "denied", reason: "approval" });
          }
          if (error instanceof StaleManagedFileError) {
            return cancelWrite(callId, { status: "stale", revision: error.revision });
          }
          if (error instanceof RevokedManagedFileError || (await revoked(grant.id, approvalId)))
            return cancelWrite(callId, { status: "denied", reason: "revoked" });
          if (!(await finish(options.journal, scope, callId, "failed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          throw error;
        }
      }),
    );
  };

  const read = async (
    untrustedInput: {
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    },
    source?: ManagedSkillSource,
  ): Promise<ManagedFileToolResult> => {
    const ranged = Object.hasOwn(untrustedInput, "range");
    const args = validateCall(
      untrustedInput,
      ranged ? ["callId", "path", "range"] : ["callId", "path"],
    );
    const range = ranged ? validateManagedFileReadRange(args["range"]) : undefined;
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    const sourceGrant = source
      ? grants.find(
          (candidate) =>
            candidate.id === source.grantId &&
            candidate.operations.has("read") &&
            inside(candidate.directory, resource.path),
        )
      : undefined;
    // A Skill resource read stays bound to the grant that admitted its Skill, so revoking that
    // grant stops it even when another grant also covers the directory.
    const grant = source
      ? sourceGrant && grantFor("read", resource.path, callId, sourceGrant)
      : grantFor("read", resource.path, callId);
    const sourceCurrent = async (): Promise<boolean> => {
      if (!source) return true;
      try {
        await checkPathComponents(root, source.skillDirectory);
        const info = await lstat(source.skillDirectory, { bigint: true });
        const target = await lstat(resource.path, { bigint: true });
        return (
          info.isDirectory() &&
          !info.isSymbolicLink() &&
          sameResource(resourceIdentity(info), source.directoryIdentity) &&
          inside(source.skillDirectory, resource.path) &&
          target.isFile() &&
          !target.isSymbolicLink() &&
          target.nlink === 1n
        );
      } catch {
        return false;
      }
    };
    if (!(await sourceCurrent())) return { status: "denied", reason: "policy" };
    if (!grant) return { status: "denied", reason: "policy" } as const;
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
      throw new Error("safe managed file open is unavailable");
    const identity = await identifyResource(root, resource.path);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    if (consent) {
      const approvalBinding = digest(
        Buffer.from(
          JSON.stringify({
            execution,
            callId,
            path: resource.relativePath,
            identity,
            range: range ?? null,
          }),
        ),
      );
      const approved = await approve(
        grant.id,
        () =>
          options.owner.requestRead?.({
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            ceilingGrantId: consentGrants.get(grant.id)?.base.id ?? grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            resourceIdentity: identity,
            journalScope: scope,
            expectedRevision: `identity:${identity.device}:${identity.inode}`,
            replacement: "",
          }) ?? Promise.resolve(undefined),
        () => ({ approvalId: grant.id }),
        approvalBinding,
      );
      if (!approved) return { status: "denied", reason: "approval" } as const;
    }
    const operation = {
      kind: range ? "managed-file-read-range" : "managed-file-read",
      ...(range ? { offset: range.offset, length: range.length } : {}),
      ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
      ...(source
        ? {
            skillSource: {
              skillId: source.skillId,
              skillDirectory: source.skillDirectory,
              sourceFile: source.sourceFile,
              grantId: source.grantId,
              directoryIdentity: {
                device: source.directoryIdentity.device,
                inode: source.directoryIdentity.inode,
              },
            },
          }
        : {}),
    };
    const signature = digest(Buffer.from(JSON.stringify({ callId, operation })));
    return withCall(callId, signature, async () => {
      const intent = await inputJournalIntent(options.journal, scope, callId, operation);
      const prior = priorEffect(intent);
      if (prior) return prior;
      if (!(await sourceCurrent()))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "policy",
          }
        );
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }
      if (range) {
        let handle: Awaited<ReturnType<typeof open>> | undefined;
        let result: FileReadResult;
        try {
          if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
            throw new Error("safe managed file open is unavailable");
          await checkPathComponents(root, resource.path);
          handle = await open(
            resource.path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          const before = await handle.stat({ bigint: true });
          if (!before.isFile() || !sameResource(resourceIdentity(before), identity))
            throw new Error("managed file changed before range read");
          if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          result = await readFileRange(handle, range);
          const after = await handle.stat({ bigint: true });
          await checkPathComponents(root, resource.path);
          const afterPath = await lstat(resource.path, { bigint: true });
          if (
            !afterPath.isFile() ||
            !sameResource(resourceIdentity(afterPath), identity) ||
            !sameResource(resourceIdentity(after), identity) ||
            before.size !== after.size ||
            before.mtimeNs !== after.mtimeNs ||
            before.ctimeNs !== after.ctimeNs ||
            before.size !== afterPath.size ||
            before.mtimeNs !== afterPath.mtimeNs ||
            before.ctimeNs !== afterPath.ctimeNs
          )
            throw new Error("managed file changed during range read");
        } catch (error) {
          if (!(await finish(options.journal, scope, callId, "failed")))
            return { status: "reconcile", reason: "result-unavailable" };
          throw error;
        } finally {
          await handle?.close();
        }
        if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        const readResult = {
          status: "completed",
          operation: "read-range",
          offset: result.offset,
          requestedBytes: result.requestedBytes,
          bytesRead: result.bytesRead,
          eof: result.eof,
          ...(result.encoding === "utf-8"
            ? ({ encoding: "utf-8", text: result.text } as const)
            : ({ encoding: "binary", diagnostic: result.diagnostic } as const)),
        } as const;
        if (!source && result.encoding === "utf-8" && options.originalStore) {
          if (!intent.effect) return { status: "reconcile", reason: "result-unavailable" };
          try {
            await options.originalStore.capture(intent.effect, { operation, result: readResult });
          } catch {
            return { status: "reconcile", reason: "result-unavailable" };
          }
        }
        if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        if (!(await finish(options.journal, scope, callId, "completed")))
          return { status: "reconcile", reason: "result-unavailable" };
        if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
          return { status: "reconcile", reason: "prior-effect" };
        return readResult;
      }
      let snapshot: FileSnapshot;
      try {
        snapshot = await readSnapshot(root, resource.path);
      } catch (error) {
        if (!(await finish(options.journal, scope, callId, "failed"))) {
          return { status: "reconcile", reason: "result-unavailable" };
        }
        throw error;
      }
      if (await revoked(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }
      if (!(await sourceCurrent()))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "policy",
          }
        );
      if (!sameResource(snapshot.identity, identity)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "stale",
            revision: snapshot.revision,
          }
        );
      }
      const readResult = {
        status: "completed",
        operation: "read",
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes),
        revision: snapshot.revision,
        ...(source
          ? {
              skillResource: {
                skillId: source.skillId,
                sourceFile: source.sourceFile,
                resourcePath: relative(source.skillDirectory, resource.path),
              },
            }
          : {}),
      } as const;
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      if (!source && options.originalStore) {
        if (!intent.effect) return { status: "reconcile", reason: "result-unavailable" };
        try {
          await options.originalStore.capture(intent.effect, { operation, result: readResult });
        } catch {
          return { status: "reconcile", reason: "result-unavailable" };
        }
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      if (!(await finish(options.journal, scope, callId, "completed")))
        return { status: "reconcile", reason: "result-unavailable" };
      if (!(await sourceCurrent()) || (await revoked(grant.id)) || !hasCurrentAuthority(grant.id))
        return { status: "reconcile", reason: "prior-effect" };
      return readResult;
    });
  };
  const skillSources = options.skillSources?.map((source) =>
    Object.freeze({ ...source, directoryIdentity: Object.freeze({ ...source.directoryIdentity }) }),
  );
  const skillResources: ManagedSkillResources | undefined = skillSources?.length
    ? Object.freeze({
        read: async (resourceInput: {
          readonly callId: string;
          readonly skillId: string;
          readonly path: string;
        }): Promise<ManagedFileToolResult> => {
          const args = validateCall(resourceInput, ["callId", "skillId", "path"]);
          const source = skillSources.find((candidate) => candidate.skillId === args["skillId"]);
          if (!source) return { status: "denied", reason: "policy" };
          const path = relativeParts(args["path"], "Skill resource path").join(sep);
          return read(
            {
              callId: nonEmptyText(args["callId"], "tool call id"),
              path: relative(root, join(source.skillDirectory, path)),
            },
            source,
          );
        },
      })
    : undefined;
  const search = async (
    untrustedInput: {
      readonly callId: string;
      readonly path: string;
      readonly query: string;
      readonly range: FileReadRange;
      readonly maxResults: number;
    },
    workspace?: {
      readonly grants: Set<string>;
      readonly signal: AbortSignal;
      readonly checkDirectory: (path: string) => Promise<void>;
    },
  ): Promise<ManagedFileToolResult> => {
    const args = validateCall(untrustedInput, ["callId", "path", "query", "range", "maxResults"]);
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    const query = args["query"];
    validateFileSearchQuery(query);
    const rangeValue = args["range"];
    if (!hasOnlyKeys(rangeValue, ["offset", "length"])) {
      throw new TypeError("file search range contains missing or unsupported fields");
    }
    const range = validateFileSearchRange(rangeValue);
    if (!workspace && range.length > MAX_FILE_READ_BYTES) {
      throw new RangeError(`file search range must not exceed ${MAX_FILE_READ_BYTES} bytes`);
    }
    const maxResults = validateFileSearchResultLimit(args["maxResults"]);
    if (typeof query !== "string") throw new TypeError("file search query must be a string");

    const grant = grantFor("read", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" } as const;
    workspace?.grants.add(grant.id);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const originalStore = options.originalStore;
    if (!originalStore) return { status: "reconcile", reason: "result-unavailable" } as const;

    let submission: Awaited<ReturnType<Journal["readSubmission"]>>;
    try {
      submission = await options.journal.readSubmission(scope);
    } catch {
      return { status: "reconcile", reason: "outcome-unknown" } as const;
    }
    if (!submission) return { status: "reconcile", reason: "outcome-unknown" } as const;
    const prior = submission.effects.find((effect) => effect.effectId === callId);
    if (prior) {
      if (prior.outcome !== "completed" || prior.resultSequence === null) {
        return {
          status: "reconcile",
          reason: prior.recovery === "outcome-unknown" ? "outcome-unknown" : "prior-effect",
          recovery: prior.recovery,
        } as const;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return { status: "denied", reason: "revoked" } as const;
      }
      const reused = await reuseStoredSearchResult({
        originalStore,
        journal: options.journal,
        scope,
        effect: prior,
        callId,
        root,
        resource,
        execution,
        grantId: grant.id,
        query,
        range,
        maxResults,
      });
      if (reused && ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id))) {
        return { status: "denied", reason: "revoked" } as const;
      }
      return reused ?? { status: "reconcile", reason: "prior-effect" };
    }

    workspace?.signal.throwIfAborted();
    await workspace?.checkDirectory(relative(root, dirname(resource.path)));
    const identity = await identifyResource(root, resource.path);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    if (consent) {
      const approvalBinding = digest(
        Buffer.from(
          JSON.stringify({
            execution,
            callId,
            path: resource.relativePath,
            identity,
            query,
            range,
            maxResults,
          }),
        ),
      );
      const approved = await approve(
        grant.id,
        () =>
          options.owner.requestRead?.(
            {
              approvalBinding,
              callId,
              execution,
              grantId: grant.id,
              path: resource.relativePath,
              workspaceRoot: root,
              resourcePath: resource.path,
              resourceIdentity: identity,
              journalScope: scope,
              expectedRevision: `identity:${identity.device}:${identity.inode}`,
              replacement: "",
            },
            workspace?.signal,
          ) ?? Promise.resolve(undefined),
        () => ({ approvalId: grant.id }),
        approvalBinding,
      );
      workspace?.signal.throwIfAborted();
      if (!approved) return { status: "denied", reason: "approval" } as const;
    }
    const operation = {
      kind: "managed-file-search",
      ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
      query,
      offset: range.offset,
      length: range.length,
      maxResults,
      ...(workspace ? { diagnoseEncoding: true } : {}),
    };
    const signature = digest(Buffer.from(JSON.stringify({ callId, operation })));
    return withCall(callId, signature, async () => {
      const intent = await inputJournalIntent(options.journal, scope, callId, operation);
      if (!intent.created) {
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        if (intent.effect?.outcome === "completed" && intent.effect.resultSequence !== null) {
          const reused = await reuseStoredSearchResult({
            originalStore,
            journal: options.journal,
            scope,
            effect: intent.effect,
            callId,
            root,
            resource,
            execution,
            grantId: grant.id,
            query,
            range,
            maxResults,
          });
          if (reused) {
            return (await revoked(grant.id)) || !hasCurrentAuthority(grant.id)
              ? { status: "denied", reason: "revoked" }
              : reused;
          }
        }
        return priorEffect(intent) ?? { status: "reconcile", reason: "prior-effect" };
      }
      if (!intent.effect) return { status: "reconcile", reason: "prior-effect" } as const;
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }

      let handle: Awaited<ReturnType<typeof open>> | undefined;
      let searched: Awaited<ReturnType<typeof searchFileRange>>;
      try {
        await checkPathComponents(root, resource.path);
        if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
          throw new Error("safe managed file open is unavailable");
        workspace?.signal.throwIfAborted();
        await workspace?.checkDirectory(relative(root, dirname(resource.path)));
        handle = await open(
          resource.path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        const before = await handle.stat({ bigint: true });
        if (!before.isFile()) throw new TypeError("managed file tools support regular files only");
        if (!sameResource(resourceIdentity(before), identity)) {
          throw new Error("managed file changed before search");
        }
        await workspace?.checkDirectory(relative(root, dirname(resource.path)));
        workspace?.signal.throwIfAborted();
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }

        searched = await searchFileRange(
          handle,
          query,
          range,
          maxResults,
          Boolean(workspace),
          workspace?.signal,
        );
        await workspace?.checkDirectory(relative(root, dirname(resource.path)));
        const after = await handle.stat({ bigint: true });
        if (
          !sameResource(resourceIdentity(after), identity) ||
          before.size !== after.size ||
          before.mtimeNs !== after.mtimeNs ||
          before.ctimeNs !== after.ctimeNs
        ) {
          throw new Error("managed file changed during search");
        }
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }
      } catch (error) {
        if (!(await finish(options.journal, scope, callId, "failed"))) {
          return { status: "reconcile", reason: "result-unavailable" } as const;
        }
        throw error;
      } finally {
        await handle?.close();
      }

      const searchResult = Object.freeze({
        status: "completed",
        operation: "search",
        offset: searched.offset,
        requestedBytes: searched.requestedBytes,
        bytesRead: searched.bytesRead,
        matches: Object.freeze([...searched.matches]),
        truncated: searched.truncated,
        ...(searched.diagnostic ? { diagnostic: searched.diagnostic } : {}),
      } as const);
      try {
        await originalStore.capture(intent.effect, { operation, result: searchResult });
      } catch {
        return { status: "reconcile", reason: "result-unavailable" } as const;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? {
            status: "denied",
            reason: "revoked",
          }
        );
      }
      if (!(await finish(options.journal, scope, callId, "completed"))) {
        return { status: "reconcile", reason: "result-unavailable" } as const;
      }
      if ((await revoked(grant.id)) || !hasCurrentAuthority(grant.id)) {
        return { status: "reconcile", reason: "prior-effect" } as const;
      }
      return searchResult;
    });
  };
  return Object.freeze({
    ...(skillResources ? { skillResources } : {}),
    ...(options.askUser === true ? { askUser: true as const } : {}),
    ...(options.originalStore ? { originals: options.originalStore } : {}),
    read: async (readInput: {
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    }) => {
      const result = await read(readInput);
      return result.status === "completed" && result.operation === "read"
        ? { ...result, text: modelFileView(runEditFormat(execution.runId), result.text) }
        : result;
    },
    search,
    har: async ({ callId, args }: { readonly callId: string; readonly args: HarArguments }) => {
      const sources = runToolsFor(options.journal)?.hars;
      return sources
        ? executeHar({
            journal: options.journal,
            scope,
            originals: options.originalStore,
            sources,
            callId,
            args,
          })
        : ({ status: "denied", reason: "policy" } as const);
    },
    workspaceSearch: async (
      request: WorkspaceSearchInput,
      signal?: AbortSignal,
    ): Promise<ManagedFileToolResult> => {
      validateWorkspaceSearch(request);
      const operation = {
        kind: "managed-workspace-search",
        root,
        execution: { ...execution },
        request,
        exclusions: configuredExcludes,
      };
      const signature = digest(Buffer.from(JSON.stringify(operation)));
      return withCall(request.callId, signature, async () => {
        const intent = await inputJournalIntent(options.journal, scope, request.callId, operation);
        if (!intent.created || !intent.effect)
          return priorEffect(intent) ?? { status: "reconcile", reason: "prior-effect" };
        if (!options.originalStore) {
          await finish(options.journal, scope, request.callId, "failed");
          return { status: "reconcile", reason: "result-unavailable" };
        }
        const controller = new AbortController();
        const abort = () => controller.abort(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        const deadline = setTimeout(
          () => controller.abort(new Error("workspace search deadline exceeded")),
          10_000,
        );
        const directories = new Map<string, ManagedFileResourceIdentity>([
          ["", resourceIdentity(rootInfo)],
        ]);
        const checkDirectory = async (path: string): Promise<void> => {
          controller.signal.throwIfAborted();
          const parts = path ? relativeParts(path, "search directory") : [];
          let current = root;
          for (let index = 0; index <= parts.length; index += 1) {
            const info = await lstat(current, { bigint: true });
            controller.signal.throwIfAborted();
            if (!info.isDirectory() || info.isSymbolicLink())
              throw new Error("workspace search directory is not a real directory");
            const key = parts.slice(0, index).join("/");
            const identity = resourceIdentity(info);
            const pinned = directories.get(key);
            if (pinned && !sameResource(pinned, identity))
              throw new Error("workspace search directory changed");
            directories.set(key, identity);
            const part = parts[index];
            if (part !== undefined) current = join(current, part);
          }
        };
        try {
          const readGrants = new Set<string>();
          const result = await searchWorkspace(
            root,
            request,
            configuredExcludes,
            (file) =>
              search(file, { grants: readGrants, signal: controller.signal, checkDirectory }),
            checkDirectory,
            controller.signal,
          );
          controller.signal.throwIfAborted();
          await options.originalStore.capture(intent.effect, { operation, result });
          controller.signal.throwIfAborted();
          if ((await revoked(...readGrants)) || !hasCurrentAuthority(...readGrants))
            return (
              (await cancelIntent(options.journal, scope, request.callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          if (!(await finish(options.journal, scope, request.callId, "completed")))
            return { status: "reconcile", reason: "result-unavailable" };
          if ((await revoked(...readGrants)) || !hasCurrentAuthority(...readGrants))
            return { status: "denied", reason: "revoked" };
          controller.signal.throwIfAborted();
          return result;
        } catch (error) {
          await finish(options.journal, scope, request.callId, "failed");
          throw error;
        } finally {
          clearTimeout(deadline);
          signal?.removeEventListener("abort", abort);
        }
      });
    },
    edit: async (untrustedInput: {
      readonly callId: string;
      readonly path: string;
      readonly expectedRevision: string;
      readonly replacement: string;
    }) => {
      const args = validateCall(untrustedInput, [
        "callId",
        "path",
        "expectedRevision",
        "replacement",
      ]);
      const callId = nonEmptyText(args["callId"], "tool call id");
      const resource = filePath(root, args["path"]);
      const expectedRevision = args["expectedRevision"];
      if (typeof expectedRevision !== "string" || !REVISION.test(expectedRevision)) {
        throw new TypeError("expected revision must be a SHA-256 file revision");
      }
      const format = runEditFormat(execution.runId);
      const payload = args["replacement"];
      if (typeof payload !== "string") throw new TypeError("replacement must be text");
      let pending = format === "whole" ? checkText(payload) : undefined;
      const grant = grantFor("edit", resource.path, callId);
      if (!grant) return { status: "denied", reason: "policy" } as const;
      if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
      const identity = await identifyResource(root, resource.path);
      if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
      if (pending === undefined) {
        let current: FileSnapshot;
        try {
          current = await readSnapshot(root, resource.path);
        } catch {
          return { status: "rejected", reason: "the file could not be read" } as const;
        }
        const resolved = resolveEdit({
          format,
          current: current.bytes,
          currentRevision: current.revision,
          expectedRevision,
          payload,
        });
        if (resolved.status !== "resolved") return resolved;
        try {
          pending = checkText(resolved.text);
        } catch {
          return {
            status: "rejected",
            reason: "the edited file is too large or not valid text",
          } as const;
        }
      }
      const replacement = pending;
      const replacementDigest = digest(replacement.bytes);
      const signature = digest(
        Buffer.from(
          JSON.stringify({
            callId,
            workspaceRoot: root,
            resourcePath: resource.path,
            relativePath: resource.relativePath,
            expectedRevision,
            replacementDigest,
            execution,
            journalScope: scope,
            grantId: grant.id,
          }),
        ),
      );
      return withCall(callId, signature, () =>
        withWriteLock(resourceLockKey(identity), async () => {
          if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
          const operation = {
            kind: "managed-file-edit",
            ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
            expectedRevision,
            replacementDigest,
          };
          const approvalBinding = digest(Buffer.from(JSON.stringify({ callId, operation })));
          const intent = await inputJournalIntent(options.journal, scope, callId, operation);
          const prior = priorEffect(intent);
          if (prior) return prior;
          if (await revoked(grant.id)) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          }
          let snapshot: FileSnapshot;
          try {
            snapshot = await readSnapshot(root, resource.path);
          } catch (error) {
            if (!(await finish(options.journal, scope, callId, "failed"))) {
              return { status: "reconcile", reason: "result-unavailable" };
            }
            throw error;
          }
          if (await revoked(grant.id)) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          }
          if (snapshot.revision !== expectedRevision) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "stale",
                revision: snapshot.revision,
              }
            );
          }
          if (!sameResource(snapshot.identity, identity)) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "stale",
                revision: snapshot.revision,
              }
            );
          }
          if (await revoked(grant.id)) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          }
          const approvalRequest: ManagedFileApprovalRequest = Object.freeze({
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            resourceIdentity: identity,
            journalScope: scope,
            expectedRevision,
            replacement: replacement.text,
          });
          let approval:
            | { readonly approvalId: string; readonly selected?: ManagedFileSelected }
            | undefined;
          try {
            approval = await approve(
              grant.id,
              () => options.owner.requestEdit(approvalRequest),
              () => ({ approvalId: grant.id }),
              approvalBinding,
            );
          } catch {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "approval",
              }
            );
          }
          if (
            !approval ||
            typeof approval.approvalId !== "string" ||
            approval.approvalId.length === 0
          ) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "approval",
              }
            );
          }
          try {
            nonEmptyText(approval.approvalId, "approval id");
          } catch {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "approval",
              }
            );
          }
          if (await revoked(grant.id, approval.approvalId)) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          }
          try {
            const latest = await readSnapshot(root, resource.path);
            if (await revoked(grant.id, approval.approvalId)) {
              return (
                (await cancelIntent(options.journal, scope, callId)) ?? {
                  status: "denied",
                  reason: "revoked",
                }
              );
            }
            if (!sameResource(latest.identity, identity) || latest.revision !== expectedRevision) {
              return (
                (await cancelIntent(options.journal, scope, callId)) ?? {
                  status: "stale",
                  revision: latest.revision,
                }
              );
            }
            const active = async () => !(await revoked(grant.id, approval.approvalId));
            // A hunk-by-hunk review wrote its own text; it is checked like the model's.
            const final =
              approval.selected === undefined
                ? replacement
                : checkText(approval.selected.replacement);
            const replaced = await replace(resource.path, latest, final.bytes, active, () =>
              hasCurrentAuthority(grant.id, approval.approvalId),
            );
            if (options.originalStore && intent.effect) {
              const oldLines = latest.bytes.toString("utf8").split("\n");
              const newLines = final.text.split("\n");
              let prefix = 0;
              while (
                prefix < oldLines.length &&
                prefix < newLines.length &&
                oldLines[prefix] === newLines[prefix]
              )
                prefix++;
              let oldEnd = oldLines.length;
              let newEnd = newLines.length;
              while (
                oldEnd > prefix &&
                newEnd > prefix &&
                oldLines[oldEnd - 1] === newLines[newEnd - 1]
              ) {
                oldEnd--;
                newEnd--;
              }
              const removed = oldEnd - prefix;
              const added = newEnd - prefix;
              // Detect multiline secrets before unchanged delimiters leave the hunk.
              const safeOldLines = redactStructured(latest.bytes.toString("utf8"), {
                preserveLines: true,
              }).value.split("\n");
              const safeNewLines = redactStructured(final.text, {
                preserveLines: true,
              }).value.split("\n");
              const diff = [
                `--- ${resource.relativePath}`,
                `+++ ${resource.relativePath}`,
                `@@ -${prefix + 1},${removed} +${prefix + 1},${added} @@`,
                ...safeOldLines.slice(prefix, oldEnd).map((line) => `-${line}`),
                ...safeNewLines.slice(prefix, newEnd).map((line) => `+${line}`),
              ].join("\n");
              try {
                await options.originalStore.capture(intent.effect, {
                  operation,
                  result: {
                    status: "completed",
                    operation: "edit",
                    revision: replaced.revision,
                    diff: redactStructured(diff).value,
                    files: [resource.relativePath],
                    added,
                    removed,
                  },
                });
              } catch {
                return { status: "reconcile", reason: "result-unavailable" };
              }
            }
            if (!(await finish(options.journal, scope, callId, "completed"))) {
              return { status: "reconcile", reason: "result-unavailable" };
            }
            if (replaced.revokedAfterCommit || !(await active())) {
              return { status: "reconcile", reason: "prior-effect" };
            }
            return {
              status: "completed",
              operation: "edit",
              revision: replaced.revision,
              ...(approval.selected === undefined ? {} : { review: approval.selected.review }),
            } as const;
          } catch (error) {
            if (error instanceof StaleManagedFileError) {
              return (
                (await cancelIntent(options.journal, scope, callId)) ?? {
                  status: "stale",
                  revision: error.revision,
                }
              );
            }
            if (
              error instanceof RevokedManagedFileError ||
              (await revoked(grant.id, approval.approvalId))
            ) {
              return (
                (await cancelIntent(options.journal, scope, callId)) ?? {
                  status: "denied",
                  reason: "revoked",
                }
              );
            }
            if (!(await finish(options.journal, scope, callId, "failed"))) {
              return { status: "reconcile", reason: "result-unavailable" };
            }
            throw error;
          }
        }),
      );
    },
    ...(writeEnabled ? { write } : {}),
  });
}

async function inputJournalIntent(
  journal: Journal,
  scope: JournalScope,
  callId: string,
  operation: ControlValue,
): ReturnType<Journal["recordIntent"]> {
  return journal.recordIntent(scope, callId, operation);
}

async function finish(
  journal: Journal,
  scope: JournalScope,
  callId: string,
  outcome: "completed" | "failed" | "cancelled",
): Promise<boolean> {
  try {
    await journal.recordResult(scope, callId, outcome);
    return true;
  } catch {
    return false;
  }
}

async function cancelIntent(
  journal: Journal,
  scope: JournalScope,
  callId: string,
): Promise<ManagedFileToolResult | undefined> {
  return (await finish(journal, scope, callId, "cancelled"))
    ? undefined
    : { status: "reconcile", reason: "result-unavailable" };
}

/**
 * A file path as a model may name it: relative to the workspace, or absolute with no empty, dot or
 * parent segment. Whether an absolute one lies inside a root the session added is the tools' call.
 */
function validateManagedFilePath(value: unknown, label: string): void {
  if (typeof value === "string" && isAbsolute(value) && !value.includes("\0")) {
    if (
      value
        .split(/[\\/]/u)
        .slice(1)
        .every((part) => part !== "" && part !== "." && part !== "..")
    )
      return;
    throw new TypeError(`${label} must not contain empty, dot, or parent segments`);
  }
  relativeParts(value, label);
}

export {
  validateManagedFilePath,
  relativeParts as validateManagedFileRelativePath,
  checkText as validateManagedFileReplacement,
};
