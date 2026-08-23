import {
  ControllerBase,
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";

/** Stable key accepted by the transcript store and by UI element identities. */
export type TranscriptKey = string | number | bigint;

/** The small set of roles that a coding-agent transcript needs to style. */
export type TranscriptRole = "assistant" | "error" | "system" | "tool" | "user";

/** How an entry's content is interpreted by the public transcript component. */
export type TranscriptEntryKind = "code" | "diff" | "markdown" | "plain";

export const MAX_TRANSCRIPT_ENTRIES = 65_536;
export const MAX_TRANSCRIPT_ENTRY_ID_LENGTH = 256;
export const MAX_TRANSCRIPT_ENTRY_LABEL_LENGTH = 4_096;
export const MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH = 1_000_000;
export const MAX_TRANSCRIPT_MATERIALIZED = 1_024;
/** Maximum aggregate UTF-8 payload retained by one transcript controller. */
export const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

/** One immutable logical row in a transcript. */
export interface TranscriptEntry {
  readonly id: TranscriptKey;
  readonly content: string;
  readonly kind?: TranscriptEntryKind;
  readonly label?: string;
  readonly language?: string;
  readonly role?: TranscriptRole;
}

/** Fields that can be changed without changing a row's stable key. */
export type TranscriptEntryPatch = Readonly<Partial<Omit<TranscriptEntry, "id">>>;

export interface TranscriptControllerOptions {
  readonly entries?: readonly TranscriptEntry[];
  /** Maximum logical rows retained; oldest rows are evicted first. */
  readonly maxEntries?: number;
  /** Maximum aggregate UTF-8 payload retained; oldest rows are evicted first. */
  readonly maxBytes?: number;
  readonly followTail?: boolean;
}

export interface TranscriptSnapshot extends ControllerSnapshot {
  readonly kind: "transcript";
  readonly entries: readonly TranscriptEntry[];
  readonly followTail: boolean;
  readonly maxEntries: number;
  readonly maxBytes: number;
  /** Aggregate UTF-8 payload of the retained rows. */
  readonly bytes: number;
  /** Number of rows evicted since construction. */
  readonly trimmed: number;
}

export interface TranscriptWindow {
  readonly entries: readonly TranscriptEntry[];
  readonly end: number;
  readonly followTail: boolean;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly start: number;
  readonly total: number;
}

type TranscriptCommand =
  | Readonly<{ readonly kind: "follow"; readonly commandId: string; readonly value: boolean }>
  | Readonly<{ readonly kind: "trim"; readonly amount: number; readonly commandId: string }>;

/**
 * Bounded, keyed transcript state. Mutation is explicit and returns a typed
 * result; rendering code only reads the immutable snapshot or a bounded window.
 */
export class TranscriptController extends ControllerBase<TranscriptSnapshot> {
  #entryIndex: Map<string, number>;
  #entrySizes: Map<string, number>;
  #bytes: number;

  constructor(options: TranscriptControllerOptions = {}) {
    const maxEntries = boundedMaximum(options.maxEntries ?? MAX_TRANSCRIPT_ENTRIES);
    const maxBytes = boundedBytes(options.maxBytes ?? MAX_TRANSCRIPT_BYTES);
    const followTail = options.followTail ?? true;
    if (typeof followTail !== "boolean") {
      throw new Error("followTail must be a boolean");
    }
    const normalized = normalizeEntries(options.entries ?? [], maxEntries, maxBytes);
    super(
      Object.freeze({
        kind: "transcript" as const,
        revision: 0n,
        status: "active" as const,
        entries: normalized.entries,
        followTail,
        maxEntries,
        maxBytes,
        bytes: normalized.bytes,
        trimmed: normalized.trimmed,
      }),
    );
    this.#entryIndex = createEntryIndex(normalized.entries);
    this.#entrySizes = createEntrySizes(normalized.entries);
    this.#bytes = normalized.bytes;
  }

  /** Add one or more new keyed rows, evicting the oldest rows at the limit. */
  append(entry: TranscriptEntry): ControllerResult<TranscriptSnapshot>;
  append(entries: readonly TranscriptEntry[]): ControllerResult<TranscriptSnapshot>;
  append(
    entryOrEntries: TranscriptEntry | readonly TranscriptEntry[],
  ): ControllerResult<TranscriptSnapshot> {
    const active = this.active("transcript.append");
    if (!active.ok) return active;
    const candidates: readonly TranscriptEntry[] = isEntryBatch(entryOrEntries)
      ? entryOrEntries
      : [entryOrEntries];
    if (candidates.length === 0) return success(this.snapshot);
    try {
      const normalizedCandidates: TranscriptEntry[] = [];
      const candidateSizes: number[] = [];
      const keys = new Set<string>();
      for (const entry of candidates) {
        const normalized = normalizeEntry(entry);
        const key = keyOf(normalized.id);
        if (this.#entryIndex.has(key) || keys.has(key)) {
          throw new Error("duplicate transcript entry key");
        }
        const size = entryByteLength(normalized);
        if (size > this.snapshot.maxBytes) {
          throw new Error("entry exceeds the aggregate transcript byte limit");
        }
        keys.add(key);
        normalizedCandidates.push(normalized);
        candidateSizes.push(size);
      }
      const next = this.snapshot.entries.concat(normalizedCandidates);
      const nextBytes = this.#bytes + candidateSizes.reduce((total, size) => total + size, 0);
      const candidateSizeByKey = new Map<string, number>();
      normalizedCandidates.forEach((candidate, index) => {
        const size = candidateSizes[index];
        if (size !== undefined) candidateSizeByKey.set(keyOf(candidate.id), size);
      });
      const retained = retainWithinBounds(
        next,
        nextBytes,
        this.snapshot.maxEntries,
        this.snapshot.maxBytes,
        (candidate) =>
          candidateSizeByKey.get(keyOf(candidate.id)) ??
          this.#entrySizes.get(keyOf(candidate.id)) ??
          entryByteLength(candidate),
      );
      const trimmed = this.snapshot.trimmed + retained.trimmed;
      if (retained.trimmed === 0) {
        let index = this.snapshot.entries.length;
        for (
          let candidateIndex = 0;
          candidateIndex < normalizedCandidates.length;
          candidateIndex++
        ) {
          const candidate = normalizedCandidates[candidateIndex];
          const size = candidateSizes[candidateIndex];
          if (candidate === undefined || size === undefined) continue;
          this.#entryIndex.set(keyOf(candidate.id), index);
          this.#entrySizes.set(keyOf(candidate.id), size);
          index += 1;
        }
        this.#bytes = retained.bytes;
        return this.commitSnapshot(next, this.snapshot.followTail, trimmed, retained.bytes, false);
      }
      this.#bytes = retained.bytes;
      this.replaceEntryIndexes(retained.entries);
      return this.commitSnapshot(
        retained.entries,
        this.snapshot.followTail,
        trimmed,
        retained.bytes,
        false,
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "transcript.append",
          describeCause(cause),
          "unique transcript entries with bounded keys and content",
        ),
      );
    }
  }

  /** Convenience alias for callers that already have a batch. */
  appendMany(entries: readonly TranscriptEntry[]): ControllerResult<TranscriptSnapshot> {
    return this.append(entries);
  }

  update(entry: TranscriptEntry): ControllerResult<TranscriptSnapshot>;
  update(id: TranscriptKey, patch: TranscriptEntryPatch): ControllerResult<TranscriptSnapshot>;
  update(
    entryOrId: TranscriptEntry | TranscriptKey,
    suppliedPatch?: TranscriptEntryPatch,
  ): ControllerResult<TranscriptSnapshot> {
    const active = this.active("transcript.update");
    if (!active.ok) return active;
    try {
      const id = normalizeKey(typeof entryOrId === "object" ? entryOrId.id : entryOrId);
      const key = keyOf(id);
      const index = this.#entryIndex.get(key) ?? -1;
      if (index < 0) {
        return failure(
          invalidInput("transcript.update", key, "the key of an existing transcript entry"),
        );
      }
      const current = this.snapshot.entries[index];
      if (current === undefined) {
        return failure(invalidInput("transcript.update", key, "an existing transcript entry"));
      }
      const patch = typeof entryOrId === "object" ? withoutId(entryOrId) : suppliedPatch;
      if (patch === undefined) {
        return failure(invalidInput("transcript.update", "missing patch", "bounded entry fields"));
      }
      const updated = normalizeEntry({ ...current, ...patch, id: current.id });
      const updatedSize = entryByteLength(updated);
      if (updatedSize > this.snapshot.maxBytes) {
        return failure(
          invalidInput(
            "transcript.update",
            key,
            "content within the aggregate transcript byte limit",
          ),
        );
      }
      const currentSize = this.#entrySizes.get(key);
      if (currentSize === undefined) {
        return failure(invalidInput("transcript.update", key, "an indexed transcript entry"));
      }
      const entries = this.snapshot.entries.slice();
      entries[index] = updated;
      const retained = retainWithinBoundsPreservingKey(
        entries,
        this.#bytes - currentSize + updatedSize,
        this.snapshot.maxEntries,
        this.snapshot.maxBytes,
        key,
        (candidate) =>
          keyOf(candidate.id) === key
            ? updatedSize
            : (this.#entrySizes.get(keyOf(candidate.id)) ?? entryByteLength(candidate)),
      );
      const trimmed = this.snapshot.trimmed + retained.trimmed;
      if (retained.trimmed === 0) {
        this.#entrySizes.set(key, updatedSize);
        this.#bytes = retained.bytes;
        return this.commitSnapshot(
          entries,
          this.snapshot.followTail,
          trimmed,
          retained.bytes,
          false,
        );
      }
      this.#bytes = retained.bytes;
      this.replaceEntryIndexes(retained.entries);
      return this.commitSnapshot(
        retained.entries,
        this.snapshot.followTail,
        trimmed,
        retained.bytes,
        false,
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "transcript.update",
          describeCause(cause),
          "bounded content and metadata for an existing key",
        ),
      );
    }
  }

  /** Keep the newest `keep` rows and report how many older rows were removed. */
  trim(keep: number = 0): ControllerResult<TranscriptSnapshot> {
    const active = this.active("transcript.trim");
    if (!active.ok) return active;
    if (!isFiniteInteger(keep) || keep < 0 || keep > this.snapshot.maxEntries) {
      return failure(
        invalidInput(
          "transcript.trim",
          String(keep),
          `an integer between 0 and ${this.snapshot.maxEntries}`,
        ),
      );
    }
    const remove = Math.max(0, this.snapshot.entries.length - keep);
    if (remove === 0) return success(this.snapshot);
    let removedBytes = 0;
    for (let index = 0; index < remove; index++) {
      const removed = this.snapshot.entries[index];
      if (removed !== undefined) removedBytes += this.#entrySizes.get(keyOf(removed.id)) ?? 0;
    }
    this.#bytes = Math.max(0, this.#bytes - removedBytes);
    this.replaceEntryIndexes(this.snapshot.entries.slice(remove));
    return this.commitSnapshot(
      this.snapshot.entries.slice(remove),
      this.snapshot.followTail,
      this.snapshot.trimmed + remove,
      this.#bytes,
      false,
    );
  }

  /** Set whether new rows should be presented from the tail of the log. */
  setFollowTail(followTail: boolean): ControllerResult<TranscriptSnapshot> {
    const active = this.active("transcript.follow-tail");
    if (!active.ok) return active;
    if (typeof followTail !== "boolean") {
      return failure(invalidInput("transcript.follow-tail", String(followTail), "a boolean"));
    }
    if (followTail === this.snapshot.followTail) return success(this.snapshot);
    return this.commitSnapshot(
      this.snapshot.entries,
      followTail,
      this.snapshot.trimmed,
      this.#bytes,
      false,
    );
  }

  /** Alias that reads naturally at call sites handling a scrolling surface. */
  followTail(followTail: boolean): ControllerResult<TranscriptSnapshot> {
    return this.setFollowTail(followTail);
  }

  /** Return at most `limit` rows, never materializing the complete logical log. */
  materialize(limit: number, offset = 0): TranscriptWindow {
    const bounded = boundedMaterialized(limit);
    const total = this.snapshot.entries.length;
    const requestedOffset = boundedOffset(offset, total);
    const start = this.snapshot.followTail
      ? Math.max(0, total - bounded)
      : Math.min(Math.max(0, requestedOffset), Math.max(0, total - bounded));
    const end = Math.min(total, start + bounded);
    return Object.freeze({
      entries: Object.freeze(this.snapshot.entries.slice(start, end)),
      end,
      followTail: this.snapshot.followTail,
      hasEarlier: start > 0,
      hasLater: end < total,
      start,
      total,
    });
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TranscriptSnapshot>> {
    const active = this.active("transcript.dispatch");
    if (!active.ok) return active;
    const command = this.commandFor(input);
    if (!command.ok) return command;
    const previous = this.snapshot;
    const changed =
      command.value.kind === "trim"
        ? this.trim(command.value.amount)
        : this.setFollowTail(command.value.value);
    if (!changed.ok) return changed;
    return success(
      Object.freeze({
        commandId: command.value.commandId,
        changed: changed.value.revision !== previous.revision,
        activated: false,
        snapshot: changed.value,
      }),
    );
  }

  private commitSnapshot(
    entries: readonly TranscriptEntry[],
    followTail: boolean,
    trimmed: number,
    bytes: number,
    indexesPrepared: boolean,
  ): ControllerResult<TranscriptSnapshot> {
    if (indexesPrepared) this.replaceEntryIndexes(entries);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        entries: entries === this.snapshot.entries ? entries : Object.freeze(entries),
        followTail,
        bytes,
        trimmed,
      }),
    );
  }

  private replaceEntryIndexes(entries: readonly TranscriptEntry[]): void {
    this.#entryIndex = createEntryIndex(entries);
    this.#entrySizes = createEntrySizes(entries);
  }

  private commandFor(input: ControllerInput): ControllerResult<TranscriptCommand> {
    if (input.kind === "keyboard") {
      if (input.key === "End") {
        return success({ kind: "follow", commandId: "transcript.follow-tail", value: true });
      }
      if (input.key === "Home") {
        return success({ kind: "follow", commandId: "transcript.stop-following", value: false });
      }
      return failure(invalidInput("transcript.keyboard", input.key, "Home or End"));
    }
    if (input.kind === "command") {
      if (input.commandId === "transcript.follow-tail") {
        return success({ kind: "follow", commandId: input.commandId, value: true });
      }
      if (input.commandId === "transcript.stop-following") {
        return success({ kind: "follow", commandId: input.commandId, value: false });
      }
      if (input.commandId === "transcript.trim") {
        if (input.amount === undefined || !isFiniteInteger(input.amount)) {
          return failure(invalidInput("transcript.command", "missing amount", "an integer amount"));
        }
        return success({ kind: "trim", commandId: input.commandId, amount: input.amount });
      }
      return failure(invalidInput("transcript.command", input.commandId, "a transcript command"));
    }
    if (input.gesture === "scroll") {
      const delta = input.delta ?? 0;
      if (!isFiniteInteger(delta) || delta === 0) {
        return failure(
          invalidInput("transcript.pointer", String(delta), "a non-zero scroll delta"),
        );
      }
      return success({ kind: "follow", commandId: "transcript.stop-following", value: false });
    }
    return failure(invalidInput("transcript.pointer", input.gesture, "scroll"));
  }
}

function normalizeEntries(
  entries: readonly TranscriptEntry[],
  maxEntries: number,
  maxBytes: number,
): NormalizedEntries {
  const normalized: TranscriptEntry[] = [];
  const keys = new Set<string>();
  let bytes = 0;
  for (const entry of entries) {
    const value = normalizeEntry(entry);
    const key = keyOf(value.id);
    if (keys.has(key)) throw new Error("duplicate transcript entry key");
    const size = entryByteLength(value);
    if (size > maxBytes) throw new Error("entry exceeds the aggregate transcript byte limit");
    keys.add(key);
    normalized.push(value);
    bytes += size;
  }
  const retained = retainWithinBounds(normalized, bytes, maxEntries, maxBytes);
  return {
    entries: Object.freeze([...retained.entries]),
    bytes: retained.bytes,
    trimmed: retained.trimmed,
  };
}

interface NormalizedEntries {
  readonly entries: readonly TranscriptEntry[];
  readonly bytes: number;
  readonly trimmed: number;
}

interface RetainedEntries {
  readonly entries: readonly TranscriptEntry[];
  readonly bytes: number;
  readonly trimmed: number;
}

function retainWithinBounds(
  entries: readonly TranscriptEntry[],
  bytes: number,
  maxEntries: number,
  maxBytes: number,
  sizeOf: (entry: TranscriptEntry) => number = entryByteLength,
): RetainedEntries {
  let start = 0;
  let retainedBytes = bytes;
  while (
    start < entries.length &&
    (entries.length - start > maxEntries || retainedBytes > maxBytes)
  ) {
    const removed = entries[start];
    if (removed !== undefined) retainedBytes -= sizeOf(removed);
    start += 1;
  }
  return {
    entries: start === 0 ? entries : entries.slice(start),
    bytes: retainedBytes,
    trimmed: start,
  };
}

/**
 * Keep an updated key addressable even when its replacement would otherwise
 * make it the first row evicted by the aggregate budget.
 */
function retainWithinBoundsPreservingKey(
  entries: readonly TranscriptEntry[],
  bytes: number,
  maxEntries: number,
  maxBytes: number,
  preservedKey: string,
  sizeOf: (entry: TranscriptEntry) => number = entryByteLength,
): RetainedEntries {
  const retained = entries.slice();
  let retainedBytes = bytes;
  let removed = 0;
  while (retained.length > maxEntries || retainedBytes > maxBytes) {
    const candidateIndex = retained.findIndex((entry) => keyOf(entry.id) !== preservedKey);
    if (candidateIndex < 0) break;
    const candidate = retained[candidateIndex];
    if (candidate === undefined) break;
    retainedBytes -= sizeOf(candidate);
    retained.splice(candidateIndex, 1);
    removed += 1;
  }
  return {
    entries: retained,
    bytes: retainedBytes,
    trimmed: removed,
  };
}

function createEntryIndex(entries: readonly TranscriptEntry[]): Map<string, number> {
  const index = new Map<string, number>();
  entries.forEach((entry, position) => index.set(keyOf(entry.id), position));
  return index;
}

function createEntrySizes(entries: readonly TranscriptEntry[]): Map<string, number> {
  const sizes = new Map<string, number>();
  entries.forEach((entry) => sizes.set(keyOf(entry.id), entryByteLength(entry)));
  return sizes;
}

function entryByteLength(entry: TranscriptEntry): number {
  let bytes = utf8ByteLength(entry.content);
  bytes += utf8ByteLength(String(entry.id));
  if (entry.kind !== undefined) bytes += utf8ByteLength(entry.kind);
  if (entry.label !== undefined) bytes += utf8ByteLength(entry.label);
  if (entry.language !== undefined) bytes += utf8ByteLength(entry.language);
  if (entry.role !== undefined) bytes += utf8ByteLength(entry.role);
  return bytes;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function normalizeEntry(entry: TranscriptEntry): TranscriptEntry {
  if (entry === null || typeof entry !== "object") throw new Error("entry must be an object");
  const id = normalizeKey(entry.id);
  if (typeof entry.content !== "string") throw new Error("entry content must be a string");
  if (entry.label !== undefined && typeof entry.label !== "string") {
    throw new Error("entry label must be a string");
  }
  if (entry.language !== undefined && typeof entry.language !== "string") {
    throw new Error("entry language must be a string");
  }
  if (entry.content.length > MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH) {
    throw new Error("entry content exceeds the supported limit");
  }
  if (entry.label !== undefined && entry.label.length > MAX_TRANSCRIPT_ENTRY_LABEL_LENGTH) {
    throw new Error("entry label exceeds the supported limit");
  }
  if (entry.language !== undefined && entry.language.length > MAX_TRANSCRIPT_ENTRY_LABEL_LENGTH) {
    throw new Error("entry language exceeds the supported limit");
  }
  if (entry.kind !== undefined && !isEntryKind(entry.kind)) throw new Error("invalid entry kind");
  if (entry.role !== undefined && !isRole(entry.role)) throw new Error("invalid entry role");
  return Object.freeze({
    id,
    content: entry.content,
    ...(entry.kind === undefined ? {} : { kind: entry.kind }),
    ...(entry.label === undefined ? {} : { label: entry.label }),
    ...(entry.language === undefined ? {} : { language: entry.language }),
    ...(entry.role === undefined ? {} : { role: entry.role }),
  });
}

function withoutId(entry: TranscriptEntry): TranscriptEntryPatch {
  return {
    content: entry.content,
    ...(entry.kind === undefined ? {} : { kind: entry.kind }),
    ...(entry.label === undefined ? {} : { label: entry.label }),
    ...(entry.language === undefined ? {} : { language: entry.language }),
    ...(entry.role === undefined ? {} : { role: entry.role }),
  };
}

function isEntryBatch(
  value: TranscriptEntry | readonly TranscriptEntry[],
): value is readonly TranscriptEntry[] {
  return Array.isArray(value);
}

function normalizeKey(value: TranscriptKey): TranscriptKey {
  if (typeof value === "string") {
    if (value.length === 0 || value.length > MAX_TRANSCRIPT_ENTRY_ID_LENGTH) {
      throw new Error("entry key exceeds the supported limit");
    }
    return value;
  }
  if (typeof value === "bigint") {
    if (String(value).length > MAX_TRANSCRIPT_ENTRY_ID_LENGTH) {
      throw new Error("entry key exceeds the supported limit");
    }
    return value;
  }
  if (!Number.isSafeInteger(value)) throw new Error("entry key must be a safe integer");
  return value;
}

function keyOf(value: TranscriptKey): string {
  return `${typeof value}:${String(value)}`;
}

function boundedMaximum(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_TRANSCRIPT_ENTRIES) {
    throw new Error(`maxEntries must be between 1 and ${MAX_TRANSCRIPT_ENTRIES}`);
  }
  return value;
}

function boundedBytes(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TRANSCRIPT_BYTES) {
    throw new Error(`maxBytes must be between 1 and ${MAX_TRANSCRIPT_BYTES}`);
  }
  return value;
}

function boundedMaterialized(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_TRANSCRIPT_MATERIALIZED) {
    throw new Error(`materialization limit must be between 1 and ${MAX_TRANSCRIPT_MATERIALIZED}`);
  }
  return value;
}

function boundedOffset(value: number, total: number): number {
  if (Number.isNaN(value)) return 0;
  if (value === Number.POSITIVE_INFINITY) return total;
  if (value === Number.NEGATIVE_INFINITY) return 0;
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(value);
}

function isEntryKind(value: TranscriptEntryKind): value is TranscriptEntryKind {
  return value === "code" || value === "diff" || value === "markdown" || value === "plain";
}

function isRole(value: TranscriptRole): value is TranscriptRole {
  return (
    value === "assistant" ||
    value === "error" ||
    value === "system" ||
    value === "tool" ||
    value === "user"
  );
}
