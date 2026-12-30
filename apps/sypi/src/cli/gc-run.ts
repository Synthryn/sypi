import { join } from "node:path";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogRow,
} from "../../../../packages/protocol/src/session-catalog.ts";
import { createOriginalCollector } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  ORIGINAL_DAY_MS,
  originalCandidates,
  originalLifetime,
  originalRetentionSettings,
} from "../../../../packages/runtime/src/artifacts/retention.ts";
import { pluginDataFolder } from "../../../../packages/runtime/src/plugins/host-values.ts";
import { historyScope } from "../../../../packages/runtime/src/service/application/session-state.ts";
import type { PrivateJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { forgetSession } from "../../../../plugins/checkpoints/src/store.ts";
import type { StorageConfig } from "../config/domains/storage.ts";
import type { ActivityBook } from "../features/home/activity.ts";

export interface GcInput {
  readonly stateDirectory: string;
  readonly storage: StorageConfig;
  /** When each session last moved; a session missing here has no known age and is never archived. */
  readonly activity: ActivityBook;
  readonly now: number;
  readonly apply: boolean;
}

export interface GcReport {
  /** Stored originals past retention; `removed` can be fewer when unfinished work still needs one. `unreadable`: kept because their retention record is corrupt. `undefined`: gc.blobs is off. */
  readonly originals:
    | { readonly eligible: number; readonly removed: number; readonly unreadable: number }
    | undefined;
  /** Sessions untouched for the cold-archive days. `undefined`: gc.archive is off. */
  readonly sessions:
    | { readonly eligible: readonly string[]; readonly archived: number }
    | undefined;
  /** Sessions past the age limit. Absent: there is no limit. */
  readonly expired?: {
    readonly eligible: number;
    readonly deleted: number;
    /** Damaged journals set aside earlier that still hold text of the deleted sessions. */
    readonly setAside?: readonly string[];
  };
}

/** The days an original is kept: the setting when set, else the retention saved from the original output view. */
function keptDays(input: GcInput): number {
  return (
    input.storage.retentionDays ||
    originalRetentionSettings(join(input.stateDirectory, "original-retention.json")).retentionDays
  );
}

async function originals(input: GcInput, journal: PrivateJournal) {
  const directory = join(input.stateDirectory, "originals");
  const cutoff = input.now - keptDays(input) * ORIGINAL_DAY_MS;
  const names = originalCandidates(directory);
  let entries = 0;
  let eligible = 0;
  let unreadable = 0;
  for (let path = await names.next(); path !== undefined; path = await names.next()) {
    entries++;
    if (path === "") continue;
    try {
      const lifetime = originalLifetime(path);
      if (!lifetime.pinned && !lifetime.expired && lifetime.createdAt <= cutoff) eligible++;
    } catch {
      unreadable++; // a corrupt record keeps its file; the rest is still scanned
    }
  }
  if (!input.apply || eligible === 0) return { eligible, removed: 0, unreadable };
  // The runtime's own collector: it keeps pinned originals and those of queued, running or suspended work.
  const collector = createOriginalCollector({
    directory,
    journal,
    now: () => input.now,
    retentionDays: () => keptDays(input),
    protectedNow: () => false,
  });
  let removed = 0;
  try {
    for (let batch = 0; batch <= Math.ceil(entries / 32); batch++)
      removed += await collector.collect();
  } finally {
    await collector.close();
  }
  return { eligible, removed, unreadable };
}

/** Unpinned, finished sessions of one library view that have not moved for `days`. */
async function untouched(
  input: GcInput,
  journal: PrivateJournal,
  scope: ReturnType<typeof historyScope>,
  view: "active" | "archived",
  days: number,
): Promise<SessionCatalogRow[]> {
  const cutoff = input.now - days * ORIGINAL_DAY_MS;
  const cold: SessionCatalogRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await journal.pageSessionCatalog(
      { ...scope, clientId: null },
      { ...DEFAULT_SESSION_CATALOG_QUERY, view },
      cursor,
    );
    for (const row of page.sessions) {
      const at = input.activity[row.identity.sessionId]?.at;
      // Pinned sessions stay; so does any session with work that has not finished.
      if (row.metadata.pinned || at === undefined || at > cutoff) continue;
      if (row.recovery === "completed" || row.recovery === "terminal") cold.push(row);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return cold;
}

async function expire(
  input: GcInput,
  journal: PrivateJournal,
  scope: ReturnType<typeof historyScope>,
): Promise<NonNullable<GcReport["expired"]>> {
  const days = input.storage.deleteSessionsAfterDays;
  const old = [
    ...(await untouched(input, journal, scope, "active", days)),
    ...(await untouched(input, journal, scope, "archived", days)),
  ];
  let deleted = 0;
  const setAside = new Set<string>();
  // No plugin runs here to be told `session.deleted`: the one that keeps files by session is erased directly.
  const checkpoints = pluginDataFolder(input.stateDirectory, {
    origin: "local:sypi-checkpoints",
    id: "checkpoints",
  });
  if (input.apply)
    for (const row of old) {
      const result = await journal.deleteSession(row.identity);
      if (result.status !== "deleted") continue;
      deleted++;
      // Its helpers' sessions went with it.
      for (const sessionId of [row.identity.sessionId, ...(result.helpers ?? [])])
        forgetSession(checkpoints, sessionId);
      for (const path of result.setAside ?? []) setAside.add(path);
    }
  return { eligible: old.length, deleted, ...(setAside.size > 0 && { setAside: [...setAside] }) };
}

async function archiveCold(
  input: GcInput,
  journal: PrivateJournal,
  scope: ReturnType<typeof historyScope>,
): Promise<NonNullable<GcReport["sessions"]>> {
  const days = input.storage.coldArchiveAfterDays;
  const cold = await untouched(input, journal, scope, "active", days);
  let archived = 0;
  if (input.apply) {
    for (const row of cold) {
      const result = await journal.updateSessionMetadata(
        { ...scope, clientId: null },
        row.identity,
        row.metadata.revision,
        {
          title: row.metadata.title,
          pinned: false,
          archived: true,
        },
      );
      if (result.status === "updated") archived++;
    }
  }
  return { eligible: cold.map((row) => row.identity.sessionId), archived };
}

/** Plans, and with `apply` carries out, the storage cleanup. Nothing is deleted without `apply`. */
export async function runGc(input: GcInput, journal: PrivateJournal): Promise<GcReport> {
  const scope = historyScope(input.stateDirectory);
  const blobs = input.storage.blobs ? await originals(input, journal) : undefined;
  // Before archiving, so what is deleted is not archived first.
  const expired =
    input.storage.deleteSessionsAfterDays > 0 ? await expire(input, journal, scope) : undefined;
  const sessions = input.storage.archive ? await archiveCold(input, journal, scope) : undefined;
  return { originals: blobs, sessions, ...(expired && { expired }) };
}
