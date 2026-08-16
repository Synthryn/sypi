import { uuidv7 } from "@synthryn/sypi-ai";
import {
  type SessionEntryCursorOptions,
  SessionError,
  type SessionStats,
  type SessionTreeEntry,
} from "../types.ts";

function updateLabelCache(labelsById: Map<string, string>, entry: SessionTreeEntry): void {
  if (entry.type !== "label") return;
  const label = entry.label?.trim();
  if (label) {
    labelsById.set(entry.targetId, label);
  } else {
    labelsById.delete(entry.targetId);
  }
}

/** The entry a session points at once `entry` is its newest record. */
export function leafIdAfterEntry(entry: SessionTreeEntry): string | null {
  return entry.type === "leaf" ? entry.targetId : entry.id;
}

/**
 * Index over a session's entry list, shared by every {@link SessionStorage}: the queries below
 * depend on nothing but the entries, so a storage only has to add its own durability.
 */
export class SessionEntryIndex {
  private readonly entries: SessionTreeEntry[];
  private readonly byId: Map<string, SessionTreeEntry>;
  private readonly labelsById = new Map<string, string>();
  private leafId: string | null;

  constructor(entries: SessionTreeEntry[] = [], leafId: string | null = null) {
    this.entries = entries;
    this.byId = new Map();
    for (const entry of entries) {
      this.byId.set(entry.id, entry);
      updateLabelCache(this.labelsById, entry);
    }
    this.leafId = leafId;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /** Id for a new entry, short enough to stay readable in session files and tree pickers. */
  createEntryId(): string {
    for (let i = 0; i < 100; i++) {
      // The uuidv7 prefix is timestamp-derived and nearly constant between calls,
      // so short ids must come from the random tail.
      const id = uuidv7().slice(-8);
      if (!this.byId.has(id)) return id;
    }
    return uuidv7();
  }

  /** Record an entry the storage has already made durable. */
  add(entry: SessionTreeEntry): void {
    this.entries.push(entry);
    this.byId.set(entry.id, entry);
    updateLabelCache(this.labelsById, entry);
    this.leafId = leafIdAfterEntry(entry);
  }

  getLeafId(): string | null {
    if (this.leafId !== null && !this.byId.has(this.leafId)) {
      throw new SessionError("invalid_session", `Entry ${this.leafId} not found`);
    }
    return this.leafId;
  }

  /** Throw unless `leafId` addresses a known entry. Storages call this before writing a leaf. */
  requireEntry(leafId: string | null): void {
    if (leafId !== null && !this.byId.has(leafId)) {
      throw new SessionError("not_found", `Entry ${leafId} not found`);
    }
  }

  getEntry(id: string): SessionTreeEntry | undefined {
    return this.byId.get(id);
  }

  findEntries<TType extends SessionTreeEntry["type"]>(
    type: TType,
  ): Array<Extract<SessionTreeEntry, { type: TType }>> {
    return this.entries.filter(
      (entry): entry is Extract<SessionTreeEntry, { type: TType }> => entry.type === type,
    );
  }

  getLabel(id: string): string | undefined {
    return this.labelsById.get(id);
  }

  getSessionName(): string | undefined {
    const entries = this.findEntries("session_info");
    return entries[entries.length - 1]?.name?.trim() || undefined;
  }

  getSessionStats(): SessionStats {
    let messageCount = 0;
    let cachedTokens = 0;
    let uncachedTokens = 0;
    let totalTokens = 0;
    let costTotal = 0;
    for (const entry of this.entries) {
      if (entry.type === "message") {
        messageCount += 1;
      }
      const usage =
        entry.type === "message"
          ? entry.message.role === "assistant"
            ? entry.message.usage
            : undefined
          : entry.type === "compaction" || entry.type === "branch_summary"
            ? entry.usage
            : undefined;
      if (
        !usage ||
        typeof usage.input !== "number" ||
        typeof usage.output !== "number" ||
        typeof usage.cacheRead !== "number" ||
        typeof usage.cacheWrite !== "number" ||
        typeof usage.cost?.total !== "number"
      ) {
        continue;
      }
      cachedTokens += usage.cacheRead;
      uncachedTokens += usage.input + usage.cacheWrite;
      totalTokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      costTotal += usage.cost.total;
    }
    return {
      messageCount,
      cachedTokens,
      uncachedTokens,
      totalTokens,
      costTotal,
    };
  }

  getPathToRootOrCompaction(leafId: string | null): SessionTreeEntry[] {
    if (leafId === null) return [];
    const path: SessionTreeEntry[] = [];
    let stopAtEntryId: string | null = null;
    let current = this.byId.get(leafId);
    if (!current) throw new SessionError("not_found", `Entry ${leafId} not found`);
    // Entries are appended with whatever parentId they carry, from a caller or from a session
    // file, and nothing proves the result acyclic, so the walk has to detect a cycle instead of
    // following it forever.
    const visited = new Set<string>();
    while (current) {
      if (visited.has(current.id)) {
        throw new SessionError("invalid_session", `Entry ${current.id} is part of a parent cycle`);
      }
      visited.add(current.id);
      path.push(current);
      if (stopAtEntryId !== null && current.id === stopAtEntryId) break;
      if (current.type === "compaction") {
        if (current.retainedTail) break;
        stopAtEntryId = current.firstKeptEntryId ?? null;
      }
      if (!current.parentId) break;
      const parent = this.byId.get(current.parentId);
      if (!parent) throw new SessionError("invalid_session", `Entry ${current.parentId} not found`);
      current = parent;
    }
    for (let left = 0, right = path.length - 1; left < right; left++, right--) {
      const entry = path[left];
      path[left] = path[right];
      path[right] = entry;
    }
    return path;
  }

  getEntries(options?: SessionEntryCursorOptions): SessionTreeEntry[] {
    const start = options?.afterEntrySeq ?? 0;
    const end = options?.limit === undefined ? undefined : start + options.limit;
    return this.entries.slice(start, end);
  }
}
