import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readPrivateJson, writePrivateJsonAtomic } from "../storage/private-files.ts";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import { isContributionDescriptor } from "../../../protocol/src/plugin-contribution-validation.ts";
import type { PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";

/** One record per folder: folders share an instance's state directory, so each needs its own file. */
const fileName = (key: ReviewedKey) =>
  `.sypi-reviewed-${createHash("sha256").update(key.workspaceId).digest("hex").slice(0, 16)}.json`;
const MAX_BYTES = 4 * 1024 * 1024;

/** What a package's contributions were reviewed against; any difference means the worker must run to say so again. */
export interface ReviewedKey {
  readonly build: string;
  readonly reviewSha: string;
  readonly profileId: string;
  readonly configRevision: string;
  readonly contract: string;
  readonly workspaceId: string;
}

/** The contributions a first run described and the observer subscriptions it kept, so a later boot need not run it. */
export interface ReviewedRecord {
  readonly descriptors: readonly ContributionDescriptor[];
  readonly subscriptions: readonly string[];
}

/** Written by the host as the package describes and subscribes; `invalidate` drops it for good. */
export interface ReviewedRecorder {
  described(descriptors: readonly ContributionDescriptor[]): void;
  subscribed(contributionId: string): void;
  invalidate(): void;
}

/** The instance's state directory name under the state root. */
export function instanceStateKey(instance: PluginHostInstance): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        instance.runtimeId,
        instance.profileId,
        instance.package.origin,
        instance.package.id,
        instance.stateNamespace,
      ]),
    )
    .digest("hex");
}

/** An empty build stamp (the runtime entry could not be read) identifies nothing, so it never matches. */
export function reviewedKey(
  build: string,
  instance: PluginHostInstance,
  mode: ContributionMode,
  workspaceId: string,
): ReviewedKey | undefined {
  if (build === "") return undefined;
  return {
    build,
    reviewSha: instance.package.digest,
    profileId: instance.profileId,
    configRevision: instance.configRevision,
    contract: JSON.stringify([mode.protocol, mode.features]),
    workspaceId,
  };
}

/** Anything unreadable, foreign or malformed is no record: the package then simply starts. */
export function readReviewedRecord(
  directory: string,
  key: ReviewedKey,
  mode: ContributionMode,
): ReviewedRecord | undefined {
  let value: unknown;
  try {
    value = readPrivateJson(join(directory, fileName(key)), MAX_BYTES);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== "object") return undefined;
  const {
    version,
    key: stored,
    descriptors,
    subscriptions,
  } = Object.fromEntries(Object.entries(value));
  if (version !== 1 || !isDeepStrictEqual(stored, key)) return undefined;
  if (!Array.isArray(descriptors) || descriptors.length === 0 || descriptors.length > 128)
    return undefined;
  const reviewed: ContributionDescriptor[] = [];
  for (const item of descriptors)
    if (isContributionDescriptor(item, mode)) reviewed.push(item);
    else return undefined;
  if (!Array.isArray(subscriptions)) return undefined;
  const kept: string[] = [];
  for (const id of subscriptions)
    if (typeof id === "string" && reviewed.some(({ contributionId }) => contributionId === id))
      kept.push(id);
    else return undefined;
  return { descriptors: reviewed, subscriptions: kept };
}

export function reviewedRecorder(
  directory: string,
  key: ReviewedKey,
  initial?: ReviewedRecord,
): ReviewedRecorder {
  const path = join(directory, fileName(key));
  let state = initial;
  const save = () => {
    if (!state) return;
    try {
      writePrivateJsonAtomic(path, { version: 1, key, ...state }, MAX_BYTES);
    } catch (error) {
      process.stderr.write(
        `sypi runtime: could not record reviewed contributions in ${directory}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  };
  return {
    described(descriptors) {
      state = { descriptors, subscriptions: [] };
      save();
    },
    subscribed(contributionId) {
      if (!state || state.subscriptions.includes(contributionId)) return;
      state = { ...state, subscriptions: [...state.subscriptions, contributionId] };
      save();
    },
    invalidate() {
      state = undefined;
      rmSync(path, { force: true });
    },
  };
}
