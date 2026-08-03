/**
 * Session-entry mapping for file checkpoints. The checkpoint store owns files;
 * this module owns stable links from a shadow commit back to a session entry.
 */

export const CHECKPOINT_SESSION_ENTRY_TYPE = "sypi.checkpoint";

export interface CheckpointSessionEntryData {
  readonly commit: string;
  readonly trigger: string;
  readonly entryId?: string;
}

export interface CheckpointSessionEntry {
  readonly type: "custom";
  readonly customType: typeof CHECKPOINT_SESSION_ENTRY_TYPE;
  readonly data: CheckpointSessionEntryData;
}

/** Last persisted session-entry id, when supplied by the host runtime. */
export function lastSessionEntryId(entries: readonly unknown[]): string | undefined {
  const last = entries.at(-1);
  if (typeof last !== "object" || last === null) return undefined;
  const id = (last as Record<string, unknown>)["id"];
  return typeof id === "string" ? id : undefined;
}

/** Narrow unknown persisted data before treating it as a checkpoint mapping. */
export function isCheckpointSessionEntry(entry: unknown): entry is CheckpointSessionEntry {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "custom" || record["customType"] !== CHECKPOINT_SESSION_ENTRY_TYPE) {
    return false;
  }
  const data = record["data"];
  if (typeof data !== "object" || data === null) return false;
  const values = data as Record<string, unknown>;
  return (
    typeof values["commit"] === "string" &&
    typeof values["trigger"] === "string" &&
    (values["entryId"] === undefined || typeof values["entryId"] === "string")
  );
}

/** Latest session mapping whose stored commit is a prefix of resolved commit. */
export function findCheckpointSessionEntry(
  entries: readonly unknown[],
  commit: string,
): CheckpointSessionEntryData | undefined {
  let matched: CheckpointSessionEntryData | undefined;
  for (const entry of entries) {
    if (isCheckpointSessionEntry(entry) && commit.startsWith(entry.data.commit.slice(0, 7))) {
      matched = entry.data;
    }
  }
  return matched;
}
