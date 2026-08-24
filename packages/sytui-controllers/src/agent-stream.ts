import {
  ControllerBase,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";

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

export const MAX_AGENT_STREAM_ENTRIES = 65_536;
export const MAX_AGENT_STREAM_BYTES = 16 * 1024 * 1024;
export const MAX_AGENT_STREAM_TEXT_LENGTH = 1_000_000;
export const MAX_AGENT_STREAM_ID_LENGTH = 256;

/** Keyed, bounded stream state for assistant/tool/reasoning transcripts. */
export class AgentStreamController extends ControllerBase<AgentStreamSnapshot> {
  #entryBytes = new Map<string, number>();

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
    super(
      Object.freeze({
        kind: "agent-stream" as const,
        revision: 0n,
        status: "active" as const,
        entries: Object.freeze(retained.entries),
        maxEntries,
        maxBytes,
        bytes: retained.bytes,
        activeId: activeId(retained.entries),
        trimmed: retained.trimmed,
      }),
    );
    this.#entryBytes = new Map<string, number>(
      retained.entries.map((entry) => [entry.id, byteLength(entry)]),
    );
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
    const entries = [...this.snapshot.entries, normalized.value];
    let bytes = this.snapshot.bytes + size;
    let trimmed = this.snapshot.trimmed;
    while (entries.length > this.snapshot.maxEntries || bytes > this.snapshot.maxBytes) {
      const removed = entries.shift();
      if (removed === undefined) break;
      bytes -= this.#entryBytes.get(removed.id) ?? byteLength(removed);
      trimmed += 1;
    }
    return this.commitEntries("agentStream.append", entries, bytes, trimmed);
  }

  update(id: string, patch: AgentStreamPatch): ControllerResult<AgentStreamSnapshot> {
    const index = this.snapshot.entries.findIndex((entry) => entry.id === id);
    if (index < 0)
      return failure(invalidInput("agentStream.update", id, "an existing stream entry ID"));
    const current = this.snapshot.entries[index];
    if (current === undefined)
      return failure(invalidInput("agentStream.update", id, "an existing entry"));
    const normalized = normalizeEntry({ ...current, ...patch, id });
    if (!normalized.ok) return normalized;
    const size = byteLength(normalized.value);
    if (size > this.snapshot.maxBytes) {
      return failure(
        invalidInput(
          "agentStream.update",
          String(size),
          "an entry within the configured byte bound",
        ),
      );
    }
    const bytes = this.snapshot.bytes - (this.#entryBytes.get(id) ?? byteLength(current)) + size;
    if (bytes > this.snapshot.maxBytes) {
      return failure(
        invalidInput(
          "agentStream.update",
          String(bytes),
          "an updated stream within the byte bound",
        ),
      );
    }
    const entries = this.snapshot.entries.slice();
    entries[index] = normalized.value;
    return this.commitEntries("agentStream.update", entries, bytes, this.snapshot.trimmed);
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
    entries: readonly AgentStreamEntry[],
    bytes: number,
    trimmed: number,
  ): ControllerResult<AgentStreamSnapshot> {
    const next = Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      entries: Object.freeze([...entries]),
      bytes,
      activeId: activeId(entries),
      trimmed,
    });
    const committed = this.commit(next);
    if (!committed.ok) return failure({ ...committed.error, operation });
    this.#entryBytes = new Map<string, number>(
      entries.map((entry) => [entry.id, byteLength(entry)]),
    );
    return committed;
  }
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

function byteLength(entry: AgentStreamEntry): number {
  return new TextEncoder().encode(
    `${entry.id}\u0000${entry.title ?? ""}\u0000${entry.content}\u0000${entry.tool ?? ""}\u0000${entry.error ?? ""}`,
  ).byteLength;
}

function activeId(entries: readonly AgentStreamEntry[]): string | null {
  return entries.findLast((entry) => entry.status === "running")?.id ?? null;
}

function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error("stream bounds must be positive integers");
  return Math.min(value, maximum);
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
