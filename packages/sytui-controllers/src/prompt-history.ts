import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import { isWellFormedUtf16 } from "./text-input-commands.ts";

export const MAX_PROMPT_HISTORY_ENTRIES = 256;
export const MAX_PROMPT_HISTORY_STASHES = 64;
export const MAX_PROMPT_HISTORY_VALUE_LENGTH = 16_384;
export const MAX_PROMPT_HISTORY_BYTES = 4 * 1024 * 1024;

export interface PromptHistoryEntry {
  readonly id: string;
  readonly value: string;
}

export interface PromptHistoryControllerOptions {
  readonly history?: readonly string[];
  readonly stash?: readonly string[];
  readonly maxEntries?: number;
  readonly maxStashes?: number;
  readonly maxBytes?: number;
}

export interface PromptHistorySnapshot extends ControllerSnapshot {
  readonly kind: "prompt-history";
  readonly open: boolean;
  readonly entries: readonly PromptHistoryEntry[];
  readonly stash: readonly PromptHistoryEntry[];
  readonly activeIndex: number;
}

export interface PromptHistoryRestore {
  readonly value: string;
  readonly snapshot: PromptHistorySnapshot;
}

/** Bounded, deterministic prompt history with an explicit draft stash. */
export class PromptHistoryController extends ControllerBase<PromptHistorySnapshot> {
  readonly #maxEntries: number;
  readonly #maxStashes: number;
  readonly #maxBytes: number;
  #nextId = 0;

  constructor(options: PromptHistoryControllerOptions = {}) {
    const maxEntries = validateLimit(
      options.maxEntries ?? MAX_PROMPT_HISTORY_ENTRIES,
      "maxEntries",
      MAX_PROMPT_HISTORY_ENTRIES,
    );
    const maxStashes = validateLimit(
      options.maxStashes ?? MAX_PROMPT_HISTORY_STASHES,
      "maxStashes",
      MAX_PROMPT_HISTORY_STASHES,
    );
    const maxBytes = validateLimit(
      options.maxBytes ?? MAX_PROMPT_HISTORY_BYTES,
      "maxBytes",
      MAX_PROMPT_HISTORY_BYTES,
    );
    const history = normalizeInitialValues(options.history ?? [], maxEntries);
    const stash = normalizeInitialValues(options.stash ?? [], maxStashes);
    const entries = history.map((value) => Object.freeze({ id: "", value }));
    const stashes = stash.map((value) => Object.freeze({ id: "", value }));
    super(
      Object.freeze({
        kind: "prompt-history" as const,
        revision: 0n,
        status: "active" as const,
        open: false,
        entries: Object.freeze(entries),
        stash: Object.freeze(stashes),
        activeIndex: -1,
      }),
    );
    this.#maxEntries = maxEntries;
    this.#maxStashes = maxStashes;
    this.#maxBytes = maxBytes;
    this.#replaceIds();
  }

  record(value: string): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.record");
    if (!active.ok) return active;
    const normalized = normalizeValue(value, "prompt.history.record");
    if (!normalized.ok) return normalized;
    const entries = withoutValue(this.snapshot.entries, normalized.value);
    const next: PromptHistoryEntry = Object.freeze({
      id: this.nextId("history"),
      value: normalized.value,
    });
    const nextEntries = [next, ...entries];
    trimEntries(nextEntries, this.#maxEntries, this.#maxBytes);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        entries: Object.freeze(nextEntries),
        activeIndex: this.snapshot.open ? 0 : -1,
      }),
    );
  }

  stash(value: string): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.stash");
    if (!active.ok) return active;
    const normalized = normalizeValue(value, "prompt.history.stash");
    if (!normalized.ok) return normalized;
    const stashes = withoutValue(this.snapshot.stash, normalized.value);
    const next: PromptHistoryEntry = Object.freeze({
      id: this.nextId("stash"),
      value: normalized.value,
    });
    const nextStashes = [next, ...stashes];
    trimEntries(nextStashes, this.#maxStashes, this.#maxBytes);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        stash: Object.freeze(nextStashes),
      }),
    );
  }

  takeStash(index = 0): ControllerResult<PromptHistoryRestore> {
    const active = this.active("prompt.history.restore-stash");
    if (!active.ok) return active;
    if (!isValidIndex(index, this.snapshot.stash)) {
      return failure(
        invalidInput("prompt.history.restore-stash", String(index), "an existing stash index"),
      );
    }
    const selected = this.snapshot.stash[index];
    if (selected === undefined) {
      return failure(
        invalidInput("prompt.history.restore-stash", String(index), "an existing stash index"),
      );
    }
    const stashes = this.snapshot.stash.filter((_, candidate) => candidate !== index);
    const committed = this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        stash: Object.freeze(stashes),
      }),
    );
    if (!committed.ok) return committed;
    return success(Object.freeze({ value: selected.value, snapshot: committed.value }));
  }

  removeStash(index: number): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.remove-stash");
    if (!active.ok) return active;
    if (!isValidIndex(index, this.snapshot.stash)) {
      return failure(
        invalidInput("prompt.history.remove-stash", String(index), "an existing stash index"),
      );
    }
    const stash = this.snapshot.stash.filter((_, candidate) => candidate !== index);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        stash: Object.freeze(stash),
      }),
    );
  }

  clear(): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.clear");
    if (!active.ok) return active;
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        entries: Object.freeze([]),
        activeIndex: -1,
      }),
    );
  }

  open(): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.open");
    if (!active.ok) return active;
    if (this.snapshot.open) return success(this.snapshot);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: true,
        activeIndex: firstEnabled(this.snapshot.entries),
      }),
    );
  }

  close(): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.close");
    if (!active.ok) return active;
    if (!this.snapshot.open) return success(this.snapshot);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: false,
        activeIndex: -1,
      }),
    );
  }

  move(amount = 1): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.move");
    if (!active.ok) return active;
    if (!isFiniteInteger(amount) || Math.abs(amount) > MAX_PROMPT_HISTORY_ENTRIES) {
      return failure(invalidInput("prompt.history.move", String(amount), "a bounded integer step"));
    }
    if (this.snapshot.entries.length === 0 || amount === 0) return success(this.snapshot);
    const current = this.snapshot.activeIndex < 0 ? 0 : this.snapshot.activeIndex;
    const next = Math.max(0, Math.min(this.snapshot.entries.length - 1, current + amount));
    return this.select(next);
  }

  select(index: number): ControllerResult<PromptHistorySnapshot> {
    const active = this.active("prompt.history.select");
    if (!active.ok) return active;
    if (!isValidIndex(index, this.snapshot.entries)) {
      return failure(
        invalidInput("prompt.history.select", String(index), "an existing history index"),
      );
    }
    if (index === this.snapshot.activeIndex) return success(this.snapshot);
    return this.commit(
      Object.freeze({ ...this.snapshot, revision: this.nextRevision(), activeIndex: index }),
    );
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<PromptHistorySnapshot>> {
    const active = this.active("prompt.history.dispatch");
    if (!active.ok) return active;
    const before = this.snapshot;
    if (input.kind === "command") {
      const result = this.dispatchCommand(input.commandId, input.index, input.amount, input.text);
      if (!result.ok) return result;
      return historyDispatch(input.commandId, before, result.value, false);
    }
    if (input.kind === "keyboard") {
      if (input.key === "Escape") {
        const result = this.close();
        if (!result.ok) return result;
        return historyDispatch("prompt.history.close", before, result.value, false);
      }
      if (input.key === "ArrowUp") {
        const result = this.move(-1);
        if (!result.ok) return result;
        return historyDispatch("prompt.history.previous", before, result.value, false);
      }
      if (input.key === "ArrowDown") {
        const result = this.move(1);
        if (!result.ok) return result;
        return historyDispatch("prompt.history.next", before, result.value, false);
      }
      if (input.key === "Home" || input.key === "End") {
        const result = this.select(input.key === "Home" ? 0 : this.snapshot.entries.length - 1);
        if (!result.ok) return result;
        return historyDispatch(
          input.key === "Home" ? "prompt.history.first" : "prompt.history.last",
          before,
          result.value,
          false,
        );
      }
      if (input.key === "Enter" || input.key === " ") {
        return this.activateDispatch("prompt.history.accept", before);
      }
      return failure(
        invalidInput(
          "prompt.history.keyboard",
          input.key,
          "ArrowUp, ArrowDown, Home, End, Enter, Space, or Escape",
        ),
      );
    }
    if (input.gesture === "activate") {
      if (input.index === undefined) return this.activateDispatch("prompt.history.accept", before);
      const result = this.select(input.index);
      if (!result.ok) return result;
      return historyDispatch("prompt.history.select", before, result.value, true);
    }
    if (input.gesture === "scroll") {
      const delta = input.delta ?? 0;
      if (!isFiniteInteger(delta) || delta === 0) {
        return failure(invalidInput("prompt.history.scroll", String(delta), "a non-zero delta"));
      }
      const result = this.move(delta > 0 ? 1 : -1);
      if (!result.ok) return result;
      return historyDispatch("prompt.history.scroll", before, result.value, false);
    }
    if (input.gesture === "context") {
      const result = this.close();
      if (!result.ok) return result;
      return historyDispatch("prompt.history.close", before, result.value, false);
    }
    return failure(
      invalidInput("prompt.history.pointer", input.gesture, "activate, scroll, or context"),
    );
  }

  private dispatchCommand(
    commandId: string,
    index: number | undefined,
    amount: number | undefined,
    text: string | undefined,
  ): ControllerResult<PromptHistorySnapshot> {
    switch (commandId) {
      case "prompt.history.open":
        return this.open();
      case "prompt.history.close":
        return this.close();
      case "prompt.history.toggle":
        return this.snapshot.open ? this.close() : this.open();
      case "prompt.history.next":
        return this.move(amount ?? 1);
      case "prompt.history.previous":
        return this.move(-(amount ?? 1));
      case "prompt.history.first":
        return this.select(0);
      case "prompt.history.last":
        return this.select(this.snapshot.entries.length - 1);
      case "prompt.history.select":
        return index === undefined
          ? failure(invalidInput(commandId, "missing index", "an existing history index"))
          : this.select(index);
      case "prompt.history.record":
        return text === undefined
          ? failure(invalidInput(commandId, "missing text", "a non-empty prompt"))
          : this.record(text);
      case "prompt.history.stash":
        return text === undefined
          ? failure(invalidInput(commandId, "missing text", "a non-empty prompt"))
          : this.stash(text);
      case "prompt.history.clear":
        return this.clear();
      case "prompt.history.accept":
        return success(this.snapshot);
      default:
        return failure(
          invalidInput("prompt.history.command", commandId, "a prompt history command"),
        );
    }
  }

  private activateDispatch(
    commandId: string,
    before: PromptHistorySnapshot,
  ): ControllerResult<ControllerDispatch<PromptHistorySnapshot>> {
    if (!this.snapshot.open || this.snapshot.activeIndex < 0) {
      return failure(invalidInput(commandId, "no active history", "an open history entry"));
    }
    return historyDispatch(commandId, before, this.snapshot, true);
  }

  private nextId(prefix: "history" | "stash"): string {
    const id = `${prefix}-${String(this.#nextId)}`;
    this.#nextId += 1;
    return id;
  }

  #replaceIds(): void {
    const entries = this.snapshot.entries.map((entry) =>
      Object.freeze({ ...entry, id: this.nextId("history") }),
    );
    const stash = this.snapshot.stash.map((entry) =>
      Object.freeze({ ...entry, id: this.nextId("stash") }),
    );
    this.commit(
      Object.freeze({
        ...this.snapshot,
        entries: Object.freeze(entries),
        stash: Object.freeze(stash),
      }),
    );
  }
}

function historyDispatch(
  commandId: string,
  before: PromptHistorySnapshot,
  snapshot: PromptHistorySnapshot,
  activated: boolean,
): ControllerResult<ControllerDispatch<PromptHistorySnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== before.revision,
      activated,
      snapshot,
    }),
  );
}

function normalizeInitialValues(values: unknown, limit: number): readonly string[] {
  if (!Array.isArray(values) || values.length > limit) {
    throw new ControllerInputError(`at most ${limit} prompt history values are supported`);
  }
  const candidates: readonly unknown[] = values;
  const normalized: string[] = [];
  for (const value of candidates) {
    const result = normalizeValue(value, "prompt.history.initial");
    if (!result.ok) throw new ControllerInputError(result.error.received[0] ?? "invalid value");
    if (!normalized.includes(result.value)) normalized.push(result.value);
  }
  return Object.freeze(normalized);
}

function normalizeValue(value: unknown, operation: string): ControllerResult<string> {
  if (typeof value !== "string" || value.length === 0 || !isWellFormedUtf16(value)) {
    return failure(
      invalidInput(
        operation,
        typeof value === "string" ? "empty or malformed" : typeof value,
        "non-empty well-formed text",
      ),
    );
  }
  if (value.length > MAX_PROMPT_HISTORY_VALUE_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(value.length),
        `text up to ${MAX_PROMPT_HISTORY_VALUE_LENGTH} code units`,
      ),
    );
  }
  return success(value);
}

function withoutValue(
  entries: readonly PromptHistoryEntry[],
  value: string,
): readonly PromptHistoryEntry[] {
  return entries.filter((entry) => entry.value !== value);
}

function firstEnabled(entries: readonly PromptHistoryEntry[]): number {
  return entries.length === 0 ? -1 : 0;
}

function isValidIndex(index: number, entries: readonly PromptHistoryEntry[]): boolean {
  return isFiniteInteger(index) && index >= 0 && index < entries.length;
}

function validateLimit(value: number, name: string, maximum: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new ControllerInputError(`${name} must be between 1 and ${maximum}`);
  }
  return value;
}

function bytesForEntries(entries: readonly PromptHistoryEntry[]): number {
  return entries.reduce((total, entry) => total + utf8Bytes(entry.value), 0);
}

function trimEntries(
  entries: PromptHistoryEntry[],
  maximumEntries: number,
  maximumBytes: number,
): void {
  while (entries.length > maximumEntries || bytesForEntries(entries) > maximumBytes) {
    entries.pop();
  }
}

function utf8Bytes(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
