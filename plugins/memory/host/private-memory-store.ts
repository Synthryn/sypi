import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  MemoryCodecError,
  validateId,
  validateMemoryEnvelopePolicy,
  type Id,
  type MemoryRecord,
  type Rev,
} from "../src/protocol.ts";
import {
  validateMemorySnapshot,
  type ApprovedMemoryEnvelopePolicy,
  type MemorySnapshot,
  type MutationEvidence,
} from "./state-model.ts";

export interface PrivateMemoryFiles {
  openPrivateSubdirectory(stateDirectory: string, workspaceDirectory: string, name: string): string;
  readPrivateUtf8(path: string, maxBytes: number): string | undefined;
  writePrivateJsonAtomic(path: string, value: unknown, maxBytes: number): void;
  withPrivateFileLock<T>(path: string, action: () => T): T;
  PrivateFileBusyError: new () => Error;
}

type FailureReason =
  | "corrupt"
  | "unsafe-file"
  | "oversized"
  | "unsupported-schema"
  | "unavailable"
  | "limit-exceeded";
export class PrivateMemoryStoreError extends Error {
  readonly reason: FailureReason | "busy";

  constructor(reason: FailureReason | "busy") {
    super(`private memory store: ${reason}`);
    this.reason = reason;
    this.name = "PrivateMemoryStoreError";
  }
}

export type StoreReplaceResult =
  | { status: "published"; revision: Rev }
  | { status: "conflict"; currentRevision: Rev | null }
  | { status: "busy" }
  | { status: "unknown" }
  | { status: "failed"; reason: FailureReason };

export interface PrivateMemoryStore {
  readSnapshot(): MemorySnapshot;
  replace(
    expectedRevision: Rev | null,
    next: {
      records: MemoryRecord[];
      revision: Rev;
      lastMutation: MutationEvidence;
    },
  ): StoreReplaceResult;
}

interface Namespace {
  profileId: Id;
  packageOrigin: Id;
  packageId: Id;
  stateNamespace: Id;
}

const MAX_BYTES = 1048576;
const DOCUMENT_KEYS = [
  "format",
  "schemaVersion",
  "profileId",
  "packageOrigin",
  "packageId",
  "stateNamespace",
  "revision",
  "records",
  "lastMutation",
];

function failure(error: unknown): PrivateMemoryStoreError {
  if (error instanceof PrivateMemoryStoreError) return error;
  if (error instanceof MemoryCodecError) {
    return new PrivateMemoryStoreError(error.code === "malformed" ? "corrupt" : error.code);
  }
  if (error instanceof RangeError) return new PrivateMemoryStoreError("oversized");
  if (
    error instanceof TypeError ||
    (typeof error === "object" && error !== null && "code" in error && error.code === "ELOOP")
  ) {
    return new PrivateMemoryStoreError("unsafe-file");
  }
  return new PrivateMemoryStoreError("unavailable");
}

// This private data library neither issues authority nor establishes evidence freshness.
export function createPrivateMemoryStore(
  files: PrivateMemoryFiles,
  location: { stateDirectory: string; workspaceDirectory: string; namespace: Namespace },
  wirePolicy: ApprovedMemoryEnvelopePolicy,
): PrivateMemoryStore {
  const namespace = {
    profileId: location.namespace.profileId,
    packageOrigin: location.namespace.packageOrigin,
    packageId: location.namespace.packageId,
    stateNamespace: location.namespace.stateNamespace,
  };
  const policy = { ...wirePolicy };
  for (const value of Object.values(namespace)) validateId(value);
  validateMemoryEnvelopePolicy(policy);
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        namespace.profileId,
        namespace.packageOrigin,
        namespace.packageId,
        namespace.stateNamespace,
      ]),
    )
    .digest("hex");
  const path = join(
    files.openPrivateSubdirectory(
      location.stateDirectory,
      location.workspaceDirectory,
      "basic-memory",
    ),
    `${digest}.json`,
  );

  function read(): MemorySnapshot {
    try {
      const text = files.readPrivateUtf8(path, MAX_BYTES);
      if (text === undefined) return { revision: null, records: [], lastMutation: null };
      let document: unknown;
      try {
        document = JSON.parse(text) as unknown;
        if (`${JSON.stringify(document)}\n` !== text) throw new Error("noncanonical encoding");
      } catch {
        throw new PrivateMemoryStoreError("corrupt");
      }
      if (typeof document !== "object" || document === null || Array.isArray(document))
        throw new PrivateMemoryStoreError("corrupt");
      const value = document as Record<string, unknown>;
      if (
        Object.keys(value).length !== DOCUMENT_KEYS.length ||
        DOCUMENT_KEYS.some((key) => !Object.hasOwn(value, key))
      )
        throw new PrivateMemoryStoreError("corrupt");
      if (value["format"] !== "sypi-basic-memory" || value["schemaVersion"] !== 1)
        throw new PrivateMemoryStoreError("unsupported-schema");
      for (const key of ["profileId", "packageOrigin", "packageId", "stateNamespace"] as const) {
        if (value[key] !== namespace[key]) throw new PrivateMemoryStoreError("corrupt");
      }
      const snapshot = {
        revision: value["revision"],
        records: value["records"],
        lastMutation: value["lastMutation"],
      };
      validateMemorySnapshot(snapshot, policy);
      if (snapshot.revision === null || snapshot.lastMutation === null)
        throw new PrivateMemoryStoreError("corrupt");
      return snapshot;
    } catch (error) {
      throw failure(error);
    }
  }

  return {
    readSnapshot() {
      try {
        return files.withPrivateFileLock(path, read);
      } catch (error) {
        if (error instanceof files.PrivateFileBusyError) throw new PrivateMemoryStoreError("busy");
        throw failure(error);
      }
    },
    replace(expectedRevision, next) {
      try {
        return files.withPrivateFileLock<StoreReplaceResult>(path, () => {
          let document: unknown;
          try {
            const current = read();
            if (current.revision !== expectedRevision)
              return { status: "conflict", currentRevision: current.revision };
            validateMemorySnapshot(next, policy);
            if (
              next.revision === null ||
              next.lastMutation === null ||
              next.revision === expectedRevision ||
              next.lastMutation.beforeRevision !== expectedRevision
            )
              throw new PrivateMemoryStoreError("corrupt");
            document = { format: "sypi-basic-memory", schemaVersion: 1, ...namespace, ...next };
            if (Buffer.byteLength(`${JSON.stringify(document)}\n`, "utf8") > MAX_BYTES)
              throw new PrivateMemoryStoreError("oversized");
          } catch (error) {
            const reason = failure(error).reason;
            return reason === "busy" ? { status: "busy" } : { status: "failed", reason };
          }
          try {
            files.writePrivateJsonAtomic(path, document, MAX_BYTES);
            return { status: "published", revision: next.revision };
          } catch {
            // A publication or cleanup exception does not prove that rename never happened.
            return { status: "unknown" };
          }
        });
      } catch (error) {
        return error instanceof files.PrivateFileBusyError
          ? { status: "busy" }
          : { status: "unknown" };
      }
    },
  };
}
