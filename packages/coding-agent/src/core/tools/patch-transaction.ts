import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  type AuthorizeProjectWriteOptions,
  withAuthorizedProjectWrites,
} from "../project-write-authority.ts";
import { canonicalizeMutationPath, withFileMutationQueues } from "./file-mutation-queue.ts";

export interface PatchModel {
  provider?: string;
  id?: string;
}

export interface ModelToolPolicy {
  toolName: string;
  isAllowed(model: PatchModel | undefined): boolean;
}

export interface ModelToolPolicyInput {
  activeTools: readonly string[];
  installedTools: readonly string[] | undefined;
  model: PatchModel | undefined;
  policy: ModelToolPolicy;
}

function sameToolSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const names = new Set(left);
  return right.every((name) => names.has(name));
}

/** Return a safe active-tool update without widening an authority set owned elsewhere. */
export function reconcileModelToolPolicy(input: ModelToolPolicyInput): string[] | undefined {
  const { activeTools, installedTools, model, policy } = input;
  const allowed = policy.isAllowed(model);
  const active = activeTools.includes(policy.toolName);
  if (allowed === active) return undefined;
  if (!allowed) return activeTools.filter((name) => name !== policy.toolName);
  if (installedTools === undefined || !sameToolSet(activeTools, installedTools)) return undefined;
  return [...activeTools, policy.toolName];
}

export interface PatchTransactionFs {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, content: string, mode?: number): Promise<void>;
  readMode?(path: string): Promise<number | undefined>;
  remove(path: string): Promise<void>;
  parentIdentities?(path: string): Promise<readonly PatchTransactionParentIdentity[]>;
}

export interface PatchTransactionParentIdentity {
  readonly path: string;
  readonly device: number;
  readonly inode: number;
}

const nodeFs: PatchTransactionFs = {
  async exists(path) {
    try {
      await stat(path);
      return true;
    } catch (error) {
      if (isMissingPathError(error)) return false;
      throw error;
    }
  },
  read: (path) => readFile(path, "utf8"),
  async write(path, content, modeOverride) {
    await mkdir(dirname(path), { recursive: true });
    const temporaryPath = join(dirname(path), `.${randomUUID()}.sypi-patch`);
    let mode = modeOverride;
    if (mode === undefined) {
      try {
        mode = (await stat(path)).mode;
      } catch (error) {
        if (!isMissingPathError(error)) throw error;
      }
    }
    try {
      await writeFile(temporaryPath, content, { encoding: "utf8", flag: "wx", mode });
      await rename(temporaryPath, path);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  },
  readMode: async (path) => (await stat(path)).mode,
  remove: (path) => rm(path),
  parentIdentities: readParentIdentities,
};

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export interface AddPatchMutation {
  type: "add";
  path: string;
  content: string;
}

/** Create or replace one file as a single transactional mutation. */
export interface WritePatchMutation {
  type: "write";
  path: string;
  content: string;
}

export interface UpdatePatchMutation {
  type: "update";
  path: string;
  update(original: string): string;
}

export interface DeletePatchMutation {
  type: "delete";
  path: string;
  validate?(original: string): void;
}

export type PatchMutation =
  | AddPatchMutation
  | WritePatchMutation
  | UpdatePatchMutation
  | DeletePatchMutation;

export interface PatchTransactionOptions {
  cwd: string;
  fs?: PatchTransactionFs;
  projectWrite?: AuthorizeProjectWriteOptions;
  signal?: AbortSignal;
}

export interface PatchTransactionChange {
  type: PatchMutation["type"];
  path: string;
}

interface Snapshot {
  exists: boolean;
  content: string | undefined;
  mode: number | undefined;
}

interface PreparedMutation {
  mutation: PatchMutation;
  absolutePath: string;
  snapshot: Snapshot;
  nextContent: string | undefined;
  parentIdentities: readonly PatchTransactionParentIdentity[];
}

export class PatchTransactionError extends Error {
  readonly rollbackErrors: readonly unknown[];

  constructor(message: string, options?: { cause?: unknown; rollbackErrors?: readonly unknown[] }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "PatchTransactionError";
    this.rollbackErrors = options?.rollbackErrors ?? [];
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new PatchTransactionError("Patch transaction aborted");
}

function transactionPath(path: string, cwd: string): string {
  if (path.trim() === "") throw new PatchTransactionError("Patch mutation path cannot be empty");
  return resolve(isAbsolute(path) ? path : join(cwd, path));
}

async function prepareMutation(
  mutation: PatchMutation,
  absolutePath: string,
  fs: PatchTransactionFs,
): Promise<PreparedMutation> {
  const parentIdentities =
    fs.parentIdentities === undefined ? [] : await fs.parentIdentities(absolutePath);
  const exists = await fs.exists(absolutePath);
  const content = exists ? await fs.read(absolutePath) : undefined;
  const mode = exists ? await fs.readMode?.(absolutePath) : undefined;
  const snapshot = { exists, content, mode };
  if (mutation.type === "add") {
    if (exists) throw new PatchTransactionError(`Add File ${mutation.path}: already exists`);
    return { mutation, absolutePath, snapshot, nextContent: mutation.content, parentIdentities };
  }
  if (mutation.type === "write") {
    return { mutation, absolutePath, snapshot, nextContent: mutation.content, parentIdentities };
  }
  if (!exists || content === undefined) {
    const operation = mutation.type === "update" ? "Update" : "Delete";
    throw new PatchTransactionError(`${operation} File ${mutation.path}: does not exist`);
  }
  if (mutation.type === "update") {
    const nextContent: unknown = mutation.update(content);
    if (typeof nextContent !== "string") {
      throw new PatchTransactionError(`Update File ${mutation.path}: update must return text`);
    }
    return { mutation, absolutePath, snapshot, nextContent, parentIdentities };
  }
  mutation.validate?.(content);
  return { mutation, absolutePath, snapshot, nextContent: undefined, parentIdentities };
}

async function restoreMutation(prepared: PreparedMutation, fs: PatchTransactionFs): Promise<void> {
  if (prepared.snapshot.exists) {
    await fs.write(prepared.absolutePath, prepared.snapshot.content ?? "", prepared.snapshot.mode);
    return;
  }
  if (await fs.exists(prepared.absolutePath)) await fs.remove(prepared.absolutePath);
}

function sameParentIdentities(
  left: readonly PatchTransactionParentIdentity[],
  right: readonly PatchTransactionParentIdentity[],
): boolean {
  return left.every((identity) => {
    const current = right.find((candidate) => candidate.path === identity.path);
    return (
      current !== undefined &&
      current.device === identity.device &&
      current.inode === identity.inode
    );
  });
}

async function verifyParentIdentities(
  prepared: PreparedMutation,
  fs: PatchTransactionFs,
): Promise<void> {
  if (fs.parentIdentities === undefined) return;
  const current = await fs.parentIdentities(prepared.absolutePath);
  if (!sameParentIdentities(prepared.parentIdentities, current)) {
    throw new PatchTransactionError(
      `Patch target parent changed during transaction: ${prepared.mutation.path}`,
    );
  }
}

async function verifySnapshots(
  prepared: readonly PreparedMutation[],
  fs: PatchTransactionFs,
): Promise<void> {
  for (const item of prepared) {
    const exists = await fs.exists(item.absolutePath);
    if (exists !== item.snapshot.exists) {
      throw new PatchTransactionError(
        `Patch target changed while the transaction was being prepared: ${item.mutation.path}`,
      );
    }
    if (!exists) {
      await verifyParentIdentities(item, fs);
      continue;
    }
    const content = await fs.read(item.absolutePath);
    if (content !== item.snapshot.content) {
      throw new PatchTransactionError(
        `Patch target changed while the transaction was being prepared: ${item.mutation.path}`,
      );
    }
    await verifyParentIdentities(item, fs);
  }
}

async function readParentIdentities(
  path: string,
): Promise<readonly PatchTransactionParentIdentity[]> {
  const identities: PatchTransactionParentIdentity[] = [];
  let current = dirname(path);
  for (;;) {
    try {
      const stats = await lstat(current);
      if (!stats.isDirectory()) {
        throw new PatchTransactionError(`Patch target parent is not a directory: ${current}`);
      }
      identities.push({ path: current, device: stats.dev, inode: stats.ino });
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }

    const parent = dirname(current);
    if (parent === current) return identities;
    current = parent;
  }
}

/**
 * Validate and prepare every file before mutation, then apply the set while all
 * target queues are held. A failed write, delete, or cancellation restores
 * every attempted target before the queues are released.
 */
export async function applyPatchTransaction(
  mutations: readonly PatchMutation[],
  options: PatchTransactionOptions,
): Promise<PatchTransactionChange[]> {
  if (mutations.length === 0)
    throw new PatchTransactionError("Patch transaction contains no mutations");
  const targets = mutations.map((mutation) => transactionPath(mutation.path, options.cwd));
  const canonicalTargets = await Promise.all(targets.map(canonicalizeMutationPath));
  if (new Set(canonicalTargets).size !== canonicalTargets.length) {
    throw new PatchTransactionError("Patch transaction contains duplicate target paths");
  }
  const fs = options.fs ?? nodeFs;

  const transact = async (
    mutationTargets: readonly string[],
  ): Promise<PatchTransactionChange[]> => {
    if (mutationTargets.length !== mutations.length) {
      throw new PatchTransactionError("Patch transaction target count does not match mutations");
    }
    throwIfAborted(options.signal);
    const prepared: PreparedMutation[] = [];
    for (let index = 0; index < mutations.length; index += 1) {
      const mutation = mutations[index];
      const target = mutationTargets[index];
      if (mutation === undefined || target === undefined) continue;
      prepared.push(await prepareMutation(mutation, target, fs));
      throwIfAborted(options.signal);
    }
    await verifySnapshots(prepared, fs);
    throwIfAborted(options.signal);

    const attempted: PreparedMutation[] = [];
    for (const item of prepared) {
      attempted.push(item);
      try {
        throwIfAborted(options.signal);
        await verifyParentIdentities(item, fs);
        if (item.mutation.type === "delete") await fs.remove(item.absolutePath);
        else await fs.write(item.absolutePath, item.nextContent ?? "");
        await verifyParentIdentities(item, fs);
        throwIfAborted(options.signal);
      } catch (error) {
        const rollbackErrors: unknown[] = [];
        for (let rollbackIndex = attempted.length - 1; rollbackIndex >= 0; rollbackIndex -= 1) {
          const target = attempted[rollbackIndex];
          if (target === undefined) continue;
          try {
            await restoreMutation(target, fs);
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        const message = error instanceof Error ? error.message : String(error);
        const rollbackSuffix =
          rollbackErrors.length === 0
            ? ""
            : `; rollback failed for ${rollbackErrors.length} target(s)`;
        throw new PatchTransactionError(`${message}${rollbackSuffix}`, {
          cause: error,
          rollbackErrors,
        });
      }
      throwIfAborted(options.signal);
    }

    return prepared.map(({ mutation }) => ({ type: mutation.type, path: mutation.path }));
  };

  return options.projectWrite === undefined
    ? withFileMutationQueues(targets, transact)
    : withAuthorizedProjectWrites(targets, options.projectWrite, async (requests) =>
        transact(requests.map((request) => request.canonicalPath)),
      );
}
