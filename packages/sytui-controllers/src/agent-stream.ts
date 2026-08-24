import {
  ControllerBase,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import { EntryStore, createEntriesView } from "./agent-stream-store.ts";

export type AgentStreamEntryStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type AgentStreamEntryKind = "assistant" | "tool" | "reasoning" | "system";

export interface AgentStreamEntry {
  readonly id: string;
  readonly kind: AgentStreamEntryKind;
  readonly status: AgentStreamEntryStatus;
  readonly title?: string;
  readonly content: string;
  readonly tool?: string;
  readonly error?: string;
}

export type AgentStreamPatch = Readonly<Partial<Omit<AgentStreamEntry, "id">>>;

/** One keyed mutation in a coalesced stream update. */
export interface AgentStreamUpdate {
  readonly id: string;
  readonly patch: AgentStreamPatch;
}

export interface AgentStreamControllerOptions {
  readonly entries?: readonly AgentStreamEntry[];
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

export interface AgentStreamSnapshot extends ControllerSnapshot {
  readonly kind: "agent-stream";
  readonly entries: readonly AgentStreamEntry[];
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly bytes: number;
  readonly activeId: string | null;
  readonly trimmed: number;
}

/** Bounded logical window over the stream's indexed entries. */
export interface AgentStreamWindow {
  readonly entries: readonly AgentStreamEntry[];
  readonly end: number;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly start: number;
  readonly total: number;
}

export const MAX_AGENT_STREAM_ENTRIES = 65_536;
export const MAX_AGENT_STREAM_BYTES = 16 * 1024 * 1024;
export const MAX_AGENT_STREAM_TEXT_LENGTH = 1_000_000;
export const MAX_AGENT_STREAM_ID_LENGTH = 256;
export const MAX_AGENT_STREAM_MATERIALIZED = 1_024;

/** Keyed, bounded stream state for assistant/tool/reasoning transcripts. */
export class AgentStreamController extends ControllerBase<AgentStreamSnapshot> {
  #entryBytes = new Map<string, number>();
  #entrySlots = new Map<string, number>();
  #entryBlockKeys = new Map<string, number>();
  #store: EntryStore;
  #nextSlot: number;
  #activeId: string | null;

  constructor(options: AgentStreamControllerOptions = {}) {
    const maxEntries = boundedMaximum(
      options.maxEntries ?? MAX_AGENT_STREAM_ENTRIES,
      MAX_AGENT_STREAM_ENTRIES,
    );
    const maxBytes = boundedMaximum(
      options.maxBytes ?? MAX_AGENT_STREAM_BYTES,
      MAX_AGENT_STREAM_BYTES,
    );
    const entries = normalizeEntries(options.entries ?? []);
    const retained = retain(entries, maxEntries, maxBytes);
    const initialActiveId =
      retained.entries.findLast((entry) => entry.status === "running")?.id ?? null;
    const store = EntryStore.from(retained.entries);
    super(
      Object.freeze({
        kind: "agent-stream" as const,
        revision: 0n,
        status: "active" as const,
        entries: createEntriesView(store),
        maxEntries,
        maxBytes,
        bytes: retained.bytes,
        activeId: initialActiveId,
        trimmed: retained.trimmed,
      }),
    );
    this.#store = store;
    this.#nextSlot = retained.entries.length;
    this.#activeId = initialActiveId;
    this.#entryBytes = new Map<string, number>(
      retained.entries.map((entry) => [entry.id, byteLength(entry)]),
    );
    for (let slot = 0; slot < retained.entries.length; slot += 1) {
      const entry = retained.entries[slot];
      if (entry === undefined) continue;
      const blockKey = store.blockKeyForSlot(slot);
      if (blockKey === undefined) throw new Error("stream entry block is missing");
      this.#entrySlots.set(entry.id, slot);
      this.#entryBlockKeys.set(entry.id, blockKey);
    }
  }

  append(entry: AgentStreamEntry): ControllerResult<AgentStreamSnapshot> {
    const normalized = normalizeEntry(entry);
    if (!normalized.ok) return normalized;
    if (this.#entryBytes.has(normalized.value.id)) {
      return failure(
        invalidInput("agentStream.append", normalized.value.id, "a new stream entry ID"),
      );
    }
    const size = byteLength(normalized.value);
    if (size > this.snapshot.maxBytes) {
      return failure(
        invalidInput(
          "agentStream.append",
          String(size),
          "an entry within the configured byte bound",
        ),
      );
    }
    const slot = this.#nextSlot;
    let store = this.#store.append(slot, normalized.value);
    let bytes = this.snapshot.bytes + size;
    let trimmed = this.snapshot.trimmed;
    const removedIds: string[] = [];
    while (store.count > this.snapshot.maxEntries || bytes > this.snapshot.maxBytes) {
      const removal = store.removeFirst();
      if (removal === null) break;
      store = removal.store;
      bytes -= this.#entryBytes.get(removal.removed.entry.id) ?? byteLength(removal.removed.entry);
      removedIds.push(removal.removed.entry.id);
      trimmed += 1;
    }
    const nextActiveId = this.nextActiveId(store, normalized.value, removedIds);
    return this.commitEntries(
      "agentStream.append",
      store,
      bytes,
      trimmed,
      normalized.value,
      slot,
      nextActiveId,
      removedIds,
    );
  }

  /** Append a synchronous batch with one snapshot/listener publication. */
  appendMany(entries: readonly AgentStreamEntry[]): ControllerResult<AgentStreamSnapshot> {
    const active = this.active("agentStream.append-many");
    if (!active.ok) return active;
    try {
      if (!isAgentStreamEntryArray(entries)) {
        return failure(invalidInput("agentStream.append-many", typeof entries, "an entry array"));
      }
      const batchLength = entries.length;
      if (!Number.isSafeInteger(batchLength) || batchLength < 0) {
        return failure(
          invalidInput("agentStream.append-many", String(batchLength), "a bounded entry array"),
        );
      }
      if (batchLength === 0) return success(this.snapshot);
      if (batchLength > this.snapshot.maxEntries) {
        return failure(
          invalidInput(
            "agentStream.append-many",
            String(batchLength),
            `at most ${String(this.snapshot.maxEntries)} entries per batch`,
          ),
        );
      }

      const normalized: AgentStreamEntry[] = [];
      const ids = new Set<string>();
      for (let index = 0; index < batchLength; index += 1) {
        const entry = entries[index];
        const value = normalizeEntry(entry);
        if (!value.ok) return failure(value.error);
        if (this.#entryBytes.has(value.value.id) || ids.has(value.value.id)) {
          return failure(
            invalidInput("agentStream.append-many", value.value.id, "unique stream entry IDs"),
          );
        }
        ids.add(value.value.id);
        normalized.push(value.value);
      }

      let store = this.#store;
      let bytes = this.snapshot.bytes;
      let trimmed = this.snapshot.trimmed;
      let activeId = this.#activeId;
      const removedIds: string[] = [];
      const changed: Array<{ readonly entry: AgentStreamEntry; readonly slot: number }> = [];
      for (const entry of normalized) {
        const slot = this.#nextSlot + changed.length;
        const size = byteLength(entry);
        if (size > this.snapshot.maxBytes) {
          return failure(
            invalidInput(
              "agentStream.append-many",
              String(size),
              "entries within the configured byte bound",
            ),
          );
        }
        store = store.append(slot, entry);
        bytes += size;
        const removedForEntry: string[] = [];
        while (store.count > this.snapshot.maxEntries || bytes > this.snapshot.maxBytes) {
          const removal = store.removeFirst();
          if (removal === null) break;
          store = removal.store;
          bytes -=
            this.#entryBytes.get(removal.removed.entry.id) ?? byteLength(removal.removed.entry);
          removedIds.push(removal.removed.entry.id);
          removedForEntry.push(removal.removed.entry.id);
          trimmed += 1;
        }
        activeId = nextActiveIdFor(activeId, store, entry, removedForEntry);
        changed.push({ entry, slot });
      }
      return this.commitBatch(
        "agentStream.append-many",
        store,
        bytes,
        trimmed,
        changed,
        activeId,
        removedIds,
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput("agentStream.append-many", describeCause(cause), "bounded stream entries"),
      );
    }
  }

  /** Return only a bounded logical window without materializing the full tree. */
  materialize(limit: number, offset = 0, followTail = true): AgentStreamWindow {
    const bounded = boundedMaterialized(limit);
    const total = this.#store.count;
    const requestedOffset = boundedOffset(offset, total);
    const start = followTail
      ? Math.max(0, total - bounded)
      : Math.min(Math.max(0, requestedOffset), Math.max(0, total - bounded));
    const end = Math.min(total, start + bounded);
    const entries: AgentStreamEntry[] = [];
    for (let index = start; index < end; index += 1) {
      const value = this.#store.at(index)?.entry;
      if (value !== undefined) entries.push(value);
    }
    return Object.freeze({
      entries: Object.freeze(entries),
      end,
      hasEarlier: start > 0,
      hasLater: end < total,
      start,
      total,
    });
  }

  update(id: string, patch: AgentStreamPatch): ControllerResult<AgentStreamSnapshot> {
    return this.updateEntries("agentStream.update", [{ id, patch }]);
  }

  /** Apply keyed mutations with one immutable snapshot and listener delivery. */
  updateMany(updates: readonly AgentStreamUpdate[]): ControllerResult<AgentStreamSnapshot> {
    return this.updateEntries("agentStream.update-many", updates);
  }

  private updateEntries(
    operation: string,
    updates: readonly AgentStreamUpdate[],
  ): ControllerResult<AgentStreamSnapshot> {
    const active = this.active(operation);
    if (!active.ok) return active;
    try {
      if (!Array.isArray(updates)) {
        return failure(invalidInput(operation, typeof updates, "an update array"));
      }
      const updateCount = updates.length;
      if (!Number.isSafeInteger(updateCount) || updateCount < 1) {
        return success(this.snapshot);
      }
      if (updateCount > this.snapshot.maxEntries) {
        return failure(invalidInput(operation, String(updateCount), "a bounded update array"));
      }

      let store = this.#store;
      let bytes = this.snapshot.bytes;
      let trimmed = this.snapshot.trimmed;
      let activeId = this.#activeId;
      const seen = new Set<string>();
      const removedIds: string[] = [];
      const changed: Array<{ readonly entry: AgentStreamEntry; readonly slot: number }> = [];

      for (let index = 0; index < updateCount; index += 1) {
        const update: unknown = Reflect.get(updates, index);
        if (!isAgentStreamUpdate(update)) {
          return failure(invalidInput(operation, "malformed update", "a keyed stream update"));
        }
        if (
          update.id.length === 0 ||
          update.id.length > MAX_AGENT_STREAM_ID_LENGTH ||
          seen.has(update.id)
        ) {
          return failure(invalidInput(operation, update.id, "unique bounded stream entry IDs"));
        }
        seen.add(update.id);
        const slot = this.#entrySlots.get(update.id);
        const blockKey = this.#entryBlockKeys.get(update.id);
        if (slot === undefined || blockKey === undefined) {
          return failure(invalidInput(operation, update.id, "an existing stream entry ID"));
        }
        const current = store.get(slot, blockKey);
        if (current === undefined) {
          return failure(invalidInput(operation, update.id, "an existing stream entry"));
        }
        const normalized = normalizeEntry({ ...current, ...update.patch, id: update.id });
        if (!normalized.ok) return failure(normalized.error);
        if (!isLegalStatusTransition(current.status, normalized.value.status)) {
          return failure(
            invalidInput(
              operation,
              `${current.status}->${normalized.value.status}`,
              "a monotonic stream lifecycle transition",
            ),
          );
        }
        const size = byteLength(normalized.value);
        if (size > this.snapshot.maxBytes) {
          return failure(
            invalidInput(operation, String(size), "an updated entry within the byte bound"),
          );
        }
        store = store.replace(slot, blockKey, normalized.value);
        bytes += size - (this.#entryBytes.get(update.id) ?? byteLength(current));
        const removedForUpdate: string[] = [];
        while (bytes > this.snapshot.maxBytes && store.count > 1) {
          const first = store.at(0);
          const removal =
            first?.entry.id === update.id ? store.removeSecond() : store.removeFirst();
          if (removal === null) break;
          store = removal.store;
          bytes -=
            this.#entryBytes.get(removal.removed.entry.id) ?? byteLength(removal.removed.entry);
          removedIds.push(removal.removed.entry.id);
          removedForUpdate.push(removal.removed.entry.id);
          trimmed += 1;
        }
        if (bytes > this.snapshot.maxBytes) {
          return failure(
            invalidInput(operation, String(bytes), "an updated stream within the byte bound"),
          );
        }
        activeId = nextActiveIdFor(activeId, store, normalized.value, removedForUpdate);
        changed.push({ entry: normalized.value, slot });
      }
      return this.commitBatch(operation, store, bytes, trimmed, changed, activeId, removedIds);
    } catch (cause: unknown) {
      return failure(invalidInput(operation, describeCause(cause), "bounded stream updates"));
    }
  }

  complete(id: string, content?: string): ControllerResult<AgentStreamSnapshot> {
    return this.update(id, { status: "completed", ...(content === undefined ? {} : { content }) });
  }

  fail(id: string, error: string): ControllerResult<AgentStreamSnapshot> {
    return this.update(id, { status: "failed", error });
  }

  cancel(id: string): ControllerResult<AgentStreamSnapshot> {
    return this.update(id, { status: "cancelled" });
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<AgentStreamSnapshot>> {
    const active = this.active("agentStream.dispatch");
    if (!active.ok) return active;
    if (input.kind !== "command") {
      return failure(invalidInput("agentStream.dispatch", input.kind, "a command input"));
    }
    const id = input.text;
    if (id === undefined || id.length === 0 || id.length > MAX_AGENT_STREAM_ID_LENGTH) {
      return failure(
        invalidInput("agentStream.dispatch", id ?? "missing", "a bounded stream entry ID"),
      );
    }
    const result =
      input.commandId === "stream.complete"
        ? this.complete(id)
        : input.commandId === "stream.cancel"
          ? this.cancel(id)
          : failure<AgentStreamSnapshot>(
              invalidInput("agentStream.dispatch", input.commandId, "stream.complete/cancel"),
            );
    if (!result.ok) return result;
    return success({
      commandId: input.commandId,
      changed: true,
      activated: true,
      snapshot: result.value,
    });
  }

  private commitEntries(
    operation: string,
    store: EntryStore,
    bytes: number,
    trimmed: number,
    changedEntry: AgentStreamEntry,
    changedSlot: number,
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): ControllerResult<AgentStreamSnapshot> {
    const next = createAgentStreamSnapshot(
      this.snapshot,
      this.nextRevision(),
      store,
      bytes,
      nextActiveId,
      trimmed,
    );
    const committed = this.commit(next);
    if (!committed.ok) return failure({ ...committed.error, operation });
    for (const removedId of removedIds) {
      this.#entryBytes.delete(removedId);
      this.#entrySlots.delete(removedId);
      this.#entryBlockKeys.delete(removedId);
    }
    this.#entryBytes.set(changedEntry.id, byteLength(changedEntry));
    const blockKey = store.blockKeyForSlot(changedSlot);
    if (blockKey === undefined) throw new Error("stream entry block is missing");
    this.#entrySlots.set(changedEntry.id, changedSlot);
    this.#entryBlockKeys.set(changedEntry.id, blockKey);
    this.#store = store;
    this.#nextSlot = Math.max(this.#nextSlot, changedSlot + 1);
    this.#activeId = nextActiveId;
    return committed;
  }

  private commitBatch(
    operation: string,
    store: EntryStore,
    bytes: number,
    trimmed: number,
    changed: readonly { readonly entry: AgentStreamEntry; readonly slot: number }[],
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): ControllerResult<AgentStreamSnapshot> {
    const next = createAgentStreamSnapshot(
      this.snapshot,
      this.nextRevision(),
      store,
      bytes,
      nextActiveId,
      trimmed,
    );
    const committed = this.commit(next);
    if (!committed.ok) return failure({ ...committed.error, operation });
    for (const removedId of removedIds) {
      this.#entryBytes.delete(removedId);
      this.#entrySlots.delete(removedId);
      this.#entryBlockKeys.delete(removedId);
    }
    for (const changedEntry of changed) {
      const blockKey = store.blockKeyForSlot(changedEntry.slot);
      if (blockKey === undefined) continue;
      this.#entryBytes.set(changedEntry.entry.id, byteLength(changedEntry.entry));
      this.#entrySlots.set(changedEntry.entry.id, changedEntry.slot);
      this.#entryBlockKeys.set(changedEntry.entry.id, blockKey);
    }
    this.#store = store;
    const lastChanged = changed.at(-1);
    if (lastChanged !== undefined) this.#nextSlot = Math.max(this.#nextSlot, lastChanged.slot + 1);
    this.#activeId = nextActiveId;
    return committed;
  }

  private nextActiveId(
    store: EntryStore,
    changedEntry: AgentStreamEntry,
    removedIds: readonly string[],
  ): string | null {
    return nextActiveIdFor(this.#activeId, store, changedEntry, removedIds);
  }
}

function nextActiveIdFor(
  currentActiveId: string | null,
  store: EntryStore,
  changedEntry: AgentStreamEntry,
  removedIds: readonly string[],
): string | null {
  if (changedEntry.status === "running") currentActiveId = changedEntry.id;
  if (changedEntry.status === "running") return currentActiveId;
  let needsSearch = false;
  if (currentActiveId === changedEntry.id) {
    currentActiveId = null;
    needsSearch = true;
  }
  if (currentActiveId !== null && removedIds.includes(currentActiveId)) {
    currentActiveId = null;
    needsSearch = true;
  }
  if (currentActiveId !== null) return currentActiveId;
  if (!needsSearch) return null;
  return store.reverseFind((entry) => entry.status === "running")?.entry.id ?? null;
}

function createAgentStreamSnapshot(
  previous: AgentStreamSnapshot,
  revision: bigint,
  store: EntryStore,
  bytes: number,
  activeId: string | null,
  trimmed: number,
): AgentStreamSnapshot {
  let entries: readonly AgentStreamEntry[] | undefined;
  return Object.freeze({
    kind: previous.kind,
    revision,
    status: previous.status,
    get entries(): readonly AgentStreamEntry[] {
      entries ??= createEntriesView(store);
      return entries;
    },
    maxEntries: previous.maxEntries,
    maxBytes: previous.maxBytes,
    bytes,
    activeId,
    trimmed,
  });
}

function normalizeEntries(entries: readonly AgentStreamEntry[]): AgentStreamEntry[] {
  const normalized: AgentStreamEntry[] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    const value = normalizeEntry(entry);
    if (!value.ok) throw new Error(value.error.received.join(" "));
    if (ids.has(value.value.id)) {
      throw new Error(`duplicate stream entry ${value.value.id}`);
    }
    ids.add(value.value.id);
    normalized.push(value.value);
  }
  return normalized;
}

function isAgentStreamEntryArray(value: unknown): value is readonly AgentStreamEntry[] {
  return Array.isArray(value);
}

function isAgentStreamUpdate(value: unknown): value is AgentStreamUpdate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as { readonly id?: unknown; readonly patch?: unknown };
  return (
    typeof candidate.id === "string" &&
    typeof candidate.patch === "object" &&
    candidate.patch !== null &&
    !Array.isArray(candidate.patch)
  );
}

function normalizeEntry(entry: AgentStreamEntry): ControllerResult<AgentStreamEntry> {
  if (
    typeof entry.id !== "string" ||
    entry.id.length === 0 ||
    entry.id.length > MAX_AGENT_STREAM_ID_LENGTH ||
    typeof entry.content !== "string" ||
    entry.content.length > MAX_AGENT_STREAM_TEXT_LENGTH ||
    !isKind(entry.kind) ||
    !isStatus(entry.status) ||
    (entry.title !== undefined &&
      (typeof entry.title !== "string" || entry.title.length > MAX_AGENT_STREAM_TEXT_LENGTH)) ||
    (entry.tool !== undefined &&
      (typeof entry.tool !== "string" || entry.tool.length > MAX_AGENT_STREAM_TEXT_LENGTH)) ||
    (entry.error !== undefined &&
      (typeof entry.error !== "string" || entry.error.length > MAX_AGENT_STREAM_TEXT_LENGTH))
  ) {
    return failure(
      invalidInput("agentStream.entry", "unbounded or malformed entry", "bounded stream fields"),
    );
  }
  return success(
    Object.freeze({
      id: entry.id,
      kind: entry.kind,
      status: entry.status,
      content: entry.content,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      ...(entry.tool === undefined ? {} : { tool: entry.tool }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
    }),
  );
}

function retain(
  entries: readonly AgentStreamEntry[],
  maxEntries: number,
  maxBytes: number,
): {
  readonly entries: readonly AgentStreamEntry[];
  readonly bytes: number;
  readonly trimmed: number;
} {
  const retained: AgentStreamEntry[] = [];
  let bytes = 0;
  let trimmed = 0;
  for (let index = entries.length - 1; index >= 0 && retained.length < maxEntries; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const size = byteLength(entry);
    if (size > maxBytes || bytes + size > maxBytes) {
      trimmed += 1;
      if (retained.length > 0) break;
      continue;
    }
    retained.push(entry);
    bytes += size;
  }
  retained.reverse();
  return {
    entries: Object.freeze(retained),
    bytes,
    trimmed: Math.max(trimmed, entries.length - retained.length),
  };
}

const STREAM_TEXT_ENCODER = new TextEncoder();

function byteLength(entry: AgentStreamEntry): number {
  return STREAM_TEXT_ENCODER.encode(
    `${entry.id}\u0000${entry.title ?? ""}\u0000${entry.content}\u0000${entry.tool ?? ""}\u0000${entry.error ?? ""}`,
  ).byteLength;
}

function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error("stream bounds must be positive integers");
  return Math.min(value, maximum);
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return MAX_AGENT_STREAM_MATERIALIZED;
  return Math.max(1, Math.min(MAX_AGENT_STREAM_MATERIALIZED, Math.floor(value)));
}

function boundedOffset(value: number, total: number): number {
  if (Number.isNaN(value) || !Number.isFinite(value))
    return value === Number.POSITIVE_INFINITY ? total : 0;
  return Math.trunc(value);
}

function isKind(value: string): value is AgentStreamEntryKind {
  return value === "assistant" || value === "tool" || value === "reasoning" || value === "system";
}

function isStatus(value: string): value is AgentStreamEntryStatus {
  return (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

function isLegalStatusTransition(
  current: AgentStreamEntryStatus,
  next: AgentStreamEntryStatus,
): boolean {
  return (
    current === next ||
    current === "queued" ||
    (current === "running" && (next === "completed" || next === "failed" || next === "cancelled"))
  );
}
