import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { renameSync, unlinkSync } from "node:fs";
import { relative, resolve } from "node:path";
import type {
  PluginManifest,
  PluginStateMigrationContext,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import { readPrivateJson, writePrivateJsonAtomic } from "../storage/private-files.ts";
import type { PluginGenerationRegistry } from "./generations.ts";
import { runOwnedCommand } from "../commands/process-runner.ts";
import { confined } from "./sandbox-placement.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/** Runtime-owned private store path is also the identity required on writer leases. */
interface StateMigrationInput {
  readonly registry: PluginGenerationRegistry;
  readonly generation: string;
  readonly previous: PluginManifest["state"];
  readonly next: PluginManifest["state"];
  readonly path: string;
  readonly maxBytes: number;
  readonly waitMs?: number;
  readonly transform: (state: PluginHostJson | undefined) => PluginHostJson;
}
interface StagedState {
  path: string;
  staged: string;
  backup: string;
  existed: boolean;
  release: (published?: boolean) => void;
  incompatible: boolean;
}
interface MigrationTransaction {
  states: StagedState[];
  closed: boolean;
}
const activation = new AsyncLocalStorage<MigrationTransaction>();

/** One writer fence covers all profiles, document keys and executable-owned state. */
export function pluginStateWriterIdentity(
  stateRoot: string,
  identity: Pick<PluginManifest["identity"], "origin" | "id">,
): string {
  return resolve(
    stateRoot,
    "plugin-state-writers",
    createHash("sha256")
      .update(JSON.stringify([identity.origin, identity.id]))
      .digest("hex"),
  );
}

/** Readiness stages private files; the synchronous receipt publication either keeps all states or restores them.
 * Like private-file writes, this does not promise multi-file power-loss atomicity.
 */
export async function withStateMigrationPublication<T>(
  operation: (publish: <R>(commit: () => R) => R) => Promise<T>,
): Promise<T> {
  const transaction: MigrationTransaction = { states: [], closed: false };
  return activation.run(transaction, async () => {
    let restoreFailed = false;
    let result!: T;
    const operationErrors: unknown[] = [];
    let committed = false;
    try {
      result = await operation((commit) => {
        transaction.closed = true;
        const published: StagedState[] = [];
        try {
          for (const state of transaction.states) {
            if (state.existed) renameSync(state.path, state.backup);
            published.push(state);
            renameSync(state.staged, state.path);
          }
          const selection = commit();
          committed = true;
          return selection;
        } catch (error) {
          const errors = [error];
          for (const state of published) {
            try {
              if (state.existed) renameSync(state.backup, state.path);
              else removeStagedFile(state.path);
            } catch (restoreError) {
              restoreFailed = true;
              errors.push(restoreError);
            }
          }
          if (restoreFailed) {
            const failure = new AggregateError(
              errors,
              "state migration restore failed; writers remain fenced",
              { cause: error },
            );
            throw failure;
          }
          throw error;
        }
      });
    } catch (error) {
      operationErrors.push(error);
    } finally {
      transaction.closed = true;
      for (const state of transaction.states) {
        try {
          removeStagedFile(state.staged);
          if (!restoreFailed) removeStagedFile(state.backup);
        } catch (error) {
          operationErrors.push(error);
        }
        if (!restoreFailed) state.release(committed && state.incompatible);
      }
    }
    if (operationErrors.length === 1) throw operationErrors[0];
    if (operationErrors.length)
      throw new AggregateError(operationErrors, "state migration publication or cleanup failed");
    return result;
  });
}

function removeStagedFile(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
      throw error;
  }
}

/** Standalone migrations publish immediately; activation readiness automatically stages until graph commit. */
export async function migratePluginState(input: StateMigrationInput): Promise<void> {
  const path = resolve(input.path);
  const transaction = activation.getStore();
  if (transaction?.closed) throw new Error("state migration activation closed");
  const incompatible =
    !input.previous.concurrentGenerationWrites || !input.next.concurrentGenerationWrites;
  const release =
    transaction || incompatible
      ? await input.registry.quiesceWriters(input.generation, path, input.waitMs, !transaction)
      : () => {};
  let retained = false;
  let published = false;
  try {
    if (transaction?.closed) throw new Error("state migration activation closed");
    const old = readPrivateJson(path, input.maxBytes) as PluginHostJson | undefined;
    const next = input.transform(old);
    if (!transaction) {
      writePrivateJsonAtomic(path, next, input.maxBytes, () => {
        published = true;
      });
      return;
    }
    const staged = `${path}.migration-${randomUUID()}`;
    writePrivateJsonAtomic(staged, next, input.maxBytes);
    transaction.states.push({
      path,
      staged,
      backup: `${staged}.backup`,
      existed: old !== undefined,
      release,
      incompatible,
    });
    retained = true;
  } finally {
    if (!retained) release(published && incompatible);
  }
}

export class StateMigrationCleanupError extends Error {}

export const MIGRATED_DATA_WARNING =
  "Data was migrated and not rolled back; the previous version may not read it. SyPi made no backup.";
export class MigratedPluginDataError extends Error {
  constructor(cause: unknown) {
    super(`${cause instanceof Error ? cause.message : String(cause)}; ${MIGRATED_DATA_WARNING}`, {
      cause,
    });
  }
}

interface PluginMigrationBoundary {
  readonly version: 1;
  readonly schema: number | null;
  readonly status: "uncertain" | "migrated";
  readonly previousDigest: string;
  readonly excludedProfiles: readonly string[];
}
export function readPluginMigrationBoundary(path: string): PluginMigrationBoundary | undefined {
  const uncertain: PluginMigrationBoundary = {
    version: 1,
    schema: null,
    status: "uncertain",
    previousDigest: "",
    excludedProfiles: [],
  };
  let value: unknown;
  try {
    value = readPrivateJson(path, 65536);
  } catch {
    return uncertain;
  }
  if (value === undefined) return undefined;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 5 ||
    !("version" in value) ||
    value.version !== 1 ||
    !("schema" in value) ||
    typeof value.schema !== "number" ||
    !Number.isSafeInteger(value.schema) ||
    value.schema < 0 ||
    !("status" in value) ||
    (value.status !== "uncertain" && value.status !== "migrated") ||
    !("previousDigest" in value) ||
    typeof value.previousDigest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(value.previousDigest) ||
    !("excludedProfiles" in value) ||
    !Array.isArray(value.excludedProfiles) ||
    !value.excludedProfiles.every((profile) => typeof profile === "string" && profile.length > 0)
  )
    return uncertain;
  return value as PluginMigrationBoundary;
}

/**
 * Developer-owned in-place migration: no state copies or rollback promises. Sandboxed, it may write
 * only the documents and folders it is given.
 */
export async function runDeclaredStateMigration(
  directory: string,
  entry: NonNullable<PluginManifest["state"]["migration"]>,
  context: PluginStateMigrationContext,
  signal: AbortSignal,
  sandboxed = false,
): Promise<void> {
  const root = realPath(directory);
  const local = (path: string) => {
    const target = realPath(resolve(root, path));
    if (relative(root, target).startsWith("..")) throw new Error("migration entry escapes package");
    return target;
  };
  const args = [...entry.args];
  if (entry.command === "node") {
    if (!args[0] || args[0].startsWith("-")) throw new Error("migration entry required");
    args[0] = local(args[0]);
  }
  const launch = {
    executable: entry.command === "node" ? realPath(process.execPath) : local(entry.command),
    argv: args,
    cwd: root,
  };
  const given = [...context.documents, ...context.directories].map(({ path }) => path);
  const result = await runOwnedCommand({
    ...launch,
    ...(sandboxed ? confined(launch, given) : {}),
    env: { SYPI_PLUGIN_STATE_MIGRATION: JSON.stringify(context) },
    signal,
    deadlineMs: 10000,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
  });
  if (!["complete", "not_started"].includes(result.cleanup.status))
    throw new StateMigrationCleanupError(
      `plugin state migration cleanup ${result.cleanup.status}; writers remain fenced; data may be partially migrated; SyPi made no backup`,
    );
  if (result.status !== "exited" || result.exitCode !== 0 || result.cleanup.status !== "complete")
    throw new Error(
      `plugin state migration failed (${result.status}, exit ${result.exitCode}, cleanup ${result.cleanup.status}); data may be partially migrated; SyPi made no backup`,
    );
}
