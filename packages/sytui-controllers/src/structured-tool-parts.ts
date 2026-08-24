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
import type { AgentStreamEntry } from "./agent-stream.ts";
import { PartStore, createPartsView } from "./structured-tool-part-store.ts";

/** Lifecycle states shared by a structured tool call and its individual parts. */
export type StructuredToolPartStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** A bounded, semantically meaningful payload in an agent/tool message. */
export type StructuredToolPart =
  | (StructuredToolPartBase & Readonly<{ readonly kind: "input"; readonly input: string }>)
  | (StructuredToolPartBase & Readonly<{ readonly kind: "output"; readonly output: string }>)
  | (StructuredToolPartBase & Readonly<{ readonly kind: "error"; readonly error: string }>)
  | (StructuredToolPartBase &
      Readonly<{
        readonly kind: "progress";
        readonly progress: number;
        readonly detail?: string;
      }>)
  | (StructuredToolPartBase & Readonly<{ readonly kind: "tool-hint"; readonly hint: string }>);

interface StructuredToolPartBase {
  readonly id: string;
  readonly messageId: string;
  readonly callId: string;
  readonly status: StructuredToolPartStatus;
  readonly title?: string;
  readonly toolName?: string;
  readonly parentCallId?: string;
  readonly background?: boolean;
  readonly expanded?: boolean;
}

/** Fields that may change while a part is streamed; identity and kind stay stable. */
export interface StructuredToolPartPatch {
  readonly status?: StructuredToolPartStatus;
  readonly title?: string;
  readonly toolName?: string;
  readonly parentCallId?: string;
  readonly background?: boolean;
  readonly expanded?: boolean;
  readonly input?: string;
  readonly output?: string;
  readonly error?: string;
  readonly progress?: number;
  readonly detail?: string;
  readonly hint?: string;
}

export type StructuredToolPartActionKind = "retry" | "cancel";

/** Declarative actions are safe to pass through scene props and action registries. */
export interface StructuredToolPartAction {
  readonly id: string;
  readonly kind: StructuredToolPartActionKind;
  readonly commandId: "tool-part.retry" | "tool-part.cancel";
  readonly partId: string;
  readonly messageId: string;
  readonly callId: string;
  readonly enabled: boolean;
}

/** Stable action identity that stays within the renderer's 128-character ID limit. */
export function structuredToolPartActionId(
  partId: string,
  kind: StructuredToolPartActionKind | "expand" | "collapse",
): string {
  const suffix = `:${kind}:${stablePartHash(partId)}`;
  return `${partId.slice(0, Math.max(1, 128 - suffix.length))}${suffix}`;
}

export interface StructuredToolPartControllerOptions {
  readonly parts?: readonly StructuredToolPart[];
  readonly maxParts?: number;
  readonly maxBytes?: number;
  /** Maximum expanded rows retained at once. */
  readonly maxExpanded?: number;
}

export interface StructuredToolPartSnapshot extends ControllerSnapshot {
  readonly kind: "structured-tool-parts";
  readonly parts: readonly StructuredToolPart[];
  readonly maxParts: number;
  readonly maxBytes: number;
  readonly maxExpanded: number;
  readonly bytes: number;
  readonly trimmed: number;
  readonly expandedCount: number;
}

export const MAX_STRUCTURED_TOOL_PARTS = 65_536;
export const MAX_STRUCTURED_TOOL_PART_BYTES = 16 * 1024 * 1024;
export const MAX_STRUCTURED_TOOL_PART_ID_LENGTH = 256;
export const MAX_STRUCTURED_TOOL_PART_TEXT_LENGTH = 1_000_000;
export const MAX_STRUCTURED_TOOL_PART_EXPANDED = 1_024;
/**
 * Turn an existing agent stream row into one structured part without changing
 * the AgentStreamEntry contract. IDs are derived only from the row's stable ID.
 */
export function structuredToolPartFromAgentStreamEntry(
  entry: AgentStreamEntry,
): StructuredToolPart {
  const common = {
    id: entry.id,
    messageId: entry.id,
    callId: entry.id,
    status: entry.status,
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(entry.tool === undefined ? {} : { toolName: entry.tool }),
  };
  if (entry.error !== undefined)
    return Object.freeze({ ...common, kind: "error", error: entry.error });
  if (entry.kind === "tool")
    return Object.freeze({ ...common, kind: "output", output: entry.content });
  if (entry.kind === "reasoning" || entry.kind === "system")
    return Object.freeze({ ...common, kind: "tool-hint", hint: entry.content });
  return Object.freeze({ ...common, kind: "output", output: entry.content });
}

export function structuredToolPartsFromAgentStream(
  entries: readonly AgentStreamEntry[],
): readonly StructuredToolPart[] {
  const result: StructuredToolPart[] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    const part = structuredToolPartFromAgentStreamEntry(entry);
    if (ids.has(part.id)) continue;
    ids.add(part.id);
    result.push(part);
  }
  return Object.freeze(result);
}

/** Return the safe retry/cancel descriptors for a part's current lifecycle. */
export function structuredToolPartActions(
  part: StructuredToolPart,
): readonly StructuredToolPartAction[] {
  if (part.status === "failed" || part.status === "cancelled") {
    return Object.freeze([action(part, "retry", "tool-part.retry")]);
  }
  if (part.status === "queued" || part.status === "running") {
    return Object.freeze([action(part, "cancel", "tool-part.cancel")]);
  }
  return Object.freeze([]);
}

function action(
  part: StructuredToolPart,
  kind: StructuredToolPartActionKind,
  commandId: StructuredToolPartAction["commandId"],
): StructuredToolPartAction {
  return Object.freeze({
    id: structuredToolPartActionId(part.id, kind),
    kind,
    commandId,
    partId: part.id,
    messageId: part.messageId,
    callId: part.callId,
    enabled: true,
  });
}

function stablePartHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Bounded structured parts with lifecycle-safe updates and declarative actions. */
export class StructuredToolPartController extends ControllerBase<StructuredToolPartSnapshot> {
  #partBytes = new Map<string, number>();
  #partSlots = new Map<string, number>();
  #partBlockKeys = new Map<string, number>();
  #expandedOrder: string[] = [];
  #store: PartStore;
  #nextSlot: number;

  constructor(options: StructuredToolPartControllerOptions = {}) {
    const maxParts = boundedMaximum(
      options.maxParts ?? MAX_STRUCTURED_TOOL_PARTS,
      MAX_STRUCTURED_TOOL_PARTS,
    );
    const maxBytes = boundedMaximum(
      options.maxBytes ?? MAX_STRUCTURED_TOOL_PART_BYTES,
      MAX_STRUCTURED_TOOL_PART_BYTES,
    );
    const maxExpanded = boundedMaximum(
      options.maxExpanded ?? MAX_STRUCTURED_TOOL_PART_EXPANDED,
      maxParts,
    );
    const normalized = normalizeParts(options.parts ?? []);
    const retained = retainParts(normalized, maxParts, maxBytes, maxExpanded);
    const store = PartStore.from(retained.parts);
    super(
      Object.freeze({
        kind: "structured-tool-parts" as const,
        revision: 0n,
        status: "active" as const,
        parts: createPartsView(store),
        maxParts,
        maxBytes,
        maxExpanded,
        bytes: retained.bytes,
        trimmed: retained.trimmed,
        expandedCount: retained.expanded.length,
      }),
    );
    this.#store = store;
    this.#nextSlot = retained.parts.length;
    this.#expandedOrder = [...retained.expanded];
    for (let slot = 0; slot < retained.parts.length; slot += 1) {
      const part = retained.parts[slot];
      if (part === undefined) continue;
      const blockKey = store.blockKeyForSlot(slot);
      if (blockKey === undefined) throw new Error("structured tool part block is missing");
      this.#partBytes.set(part.id, partByteLength(part));
      this.#partSlots.set(part.id, slot);
      this.#partBlockKeys.set(part.id, blockKey);
    }
  }

  append(part: StructuredToolPart): ControllerResult<StructuredToolPartSnapshot> {
    const normalized = normalizePart(part);
    if (!normalized.ok) return normalized;
    if (this.#partBytes.has(normalized.value.id)) {
      return failure(invalidInput("toolPart.append", normalized.value.id, "a new part ID"));
    }
    const size = partByteLength(normalized.value);
    if (size > this.snapshot.maxBytes) {
      return failure(invalidInput("toolPart.append", String(size), "a part within the byte bound"));
    }
    let store = this.#store.append(this.#nextSlot, normalized.value);
    let bytes = this.snapshot.bytes + size;
    let trimmed = this.snapshot.trimmed;
    const removedIds: string[] = [];
    while (store.count > this.snapshot.maxParts || bytes > this.snapshot.maxBytes) {
      const removal = store.removeFirst();
      if (removal === null) break;
      store = removal.store;
      bytes -= this.#partBytes.get(removal.removed.part.id) ?? partByteLength(removal.removed.part);
      removedIds.push(removal.removed.part.id);
      trimmed += 1;
    }
    const expandedOrder = this.nextExpandedOrder(normalized.value, removedIds);
    return this.commitParts(
      store,
      bytes,
      trimmed,
      normalized.value,
      this.#nextSlot,
      expandedOrder,
      removedIds,
    );
  }

  update(id: string, patch: StructuredToolPartPatch): ControllerResult<StructuredToolPartSnapshot> {
    const slot = this.#partSlots.get(id);
    const blockKey = this.#partBlockKeys.get(id);
    if (slot === undefined || blockKey === undefined)
      return failure(invalidInput("toolPart.update", id, "an existing part ID"));
    const current = this.#store.get(slot, blockKey);
    if (current === undefined)
      return failure(invalidInput("toolPart.update", id, "an existing part"));
    const merged = mergePart(current, patch);
    const normalized = normalizePart(merged);
    if (!normalized.ok) return normalized;
    if (!isLegalPartTransition(current.status, normalized.value.status)) {
      return failure(
        invalidInput(
          "toolPart.update",
          `${current.status}->${normalized.value.status}`,
          "a monotonic tool-part lifecycle transition",
        ),
      );
    }
    const size = partByteLength(normalized.value);
    if (size > this.snapshot.maxBytes)
      return failure(invalidInput("toolPart.update", String(size), "a part within the byte bound"));
    let store = this.#store.replace(slot, blockKey, normalized.value);
    let bytes = this.snapshot.bytes - (this.#partBytes.get(id) ?? partByteLength(current)) + size;
    let trimmed = this.snapshot.trimmed;
    const removedIds: string[] = [];
    while (bytes > this.snapshot.maxBytes && store.count > 1) {
      const first = store.at(0);
      const removal = first?.part.id === id ? store.removeSecond() : store.removeFirst();
      if (removal === null) break;
      store = removal.store;
      bytes -= this.#partBytes.get(removal.removed.part.id) ?? partByteLength(removal.removed.part);
      removedIds.push(removal.removed.part.id);
      trimmed += 1;
    }
    if (bytes > this.snapshot.maxBytes)
      return failure(
        invalidInput("toolPart.update", String(bytes), "a bounded tool-part snapshot"),
      );
    const expandedOrder = this.nextExpandedOrder(normalized.value, removedIds);
    return this.commitParts(
      store,
      bytes,
      trimmed,
      normalized.value,
      slot,
      expandedOrder,
      removedIds,
    );
  }

  complete(
    id: string,
    patch: StructuredToolPartPatch = {},
  ): ControllerResult<StructuredToolPartSnapshot> {
    return this.update(id, { ...patch, status: "completed" });
  }

  fail(id: string, error: string): ControllerResult<StructuredToolPartSnapshot> {
    return this.update(id, { status: "failed", error });
  }

  cancel(id: string): ControllerResult<StructuredToolPartSnapshot> {
    return this.update(id, { status: "cancelled" });
  }

  retry(id: string): ControllerResult<StructuredToolPartSnapshot> {
    const slot = this.#partSlots.get(id);
    const blockKey = this.#partBlockKeys.get(id);
    if (slot === undefined || blockKey === undefined)
      return failure(invalidInput("toolPart.retry", id, "an existing part ID"));
    const current = this.#store.get(slot, blockKey);
    if (current === undefined || (current.status !== "failed" && current.status !== "cancelled")) {
      return failure(invalidInput("toolPart.retry", id, "a failed or cancelled part"));
    }
    return this.update(id, { status: "queued" });
  }

  setExpanded(id: string, expanded: boolean): ControllerResult<StructuredToolPartSnapshot> {
    const slot = this.#partSlots.get(id);
    const blockKey = this.#partBlockKeys.get(id);
    if (slot === undefined || blockKey === undefined)
      return failure(invalidInput("toolPart.expand", id, "an existing part ID"));
    return this.update(id, { expanded });
  }

  toggleExpanded(id: string): ControllerResult<StructuredToolPartSnapshot> {
    const part = this.partById(id);
    if (part === undefined)
      return failure(invalidInput("toolPart.toggleExpanded", id, "an existing part ID"));
    return this.setExpanded(id, part.expanded !== true);
  }

  partById(id: string): StructuredToolPart | undefined {
    const slot = this.#partSlots.get(id);
    const blockKey = this.#partBlockKeys.get(id);
    return slot === undefined || blockKey === undefined
      ? undefined
      : this.#store.get(slot, blockKey);
  }

  materialize(limit = 128, offset = 0, followTail = true): readonly StructuredToolPart[] {
    const boundedLimit = Math.max(
      1,
      Math.min(MAX_STRUCTURED_TOOL_PART_EXPANDED, Math.floor(limit)),
    );
    const total = this.#store.count;
    const start = followTail
      ? Math.max(0, total - boundedLimit)
      : Math.min(Math.max(0, Math.floor(offset)), Math.max(0, total - boundedLimit));
    const result: StructuredToolPart[] = [];
    for (let index = start; index < Math.min(total, start + boundedLimit); index += 1) {
      const part = this.#store.at(index)?.part;
      if (part !== undefined) result.push(part);
    }
    return Object.freeze(result);
  }

  dispatch(
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<StructuredToolPartSnapshot>> {
    const active = this.active("toolPart.dispatch");
    if (!active.ok) return active;
    if (input.kind !== "command")
      return failure(invalidInput("toolPart.dispatch", input.kind, "a command input"));
    const id = input.text;
    if (id === undefined || id.length === 0 || id.length > MAX_STRUCTURED_TOOL_PART_ID_LENGTH)
      return failure(invalidInput("toolPart.dispatch", id ?? "missing", "a bounded part ID"));
    const result =
      input.commandId === "tool-part.retry"
        ? this.retry(id)
        : input.commandId === "tool-part.cancel"
          ? this.cancel(id)
          : input.commandId === "tool-part.expand"
            ? this.setExpanded(id, true)
            : input.commandId === "tool-part.collapse"
              ? this.setExpanded(id, false)
              : failure<StructuredToolPartSnapshot>(
                  invalidInput(
                    "toolPart.dispatch",
                    input.commandId,
                    "tool-part.retry/cancel/expand/collapse",
                  ),
                );
    if (!result.ok) return result;
    return success({
      commandId: input.commandId,
      changed: true,
      activated: true,
      snapshot: result.value,
    });
  }

  private nextExpandedOrder(
    part: StructuredToolPart,
    removedIds: readonly string[],
  ): readonly string[] {
    const removed = new Set(removedIds);
    const next = this.#expandedOrder.filter((id) => id !== part.id && !removed.has(id));
    if (part.expanded === true) next.push(part.id);
    while (next.length > this.snapshot.maxExpanded) next.shift();
    return next;
  }

  private commitParts(
    store: PartStore,
    bytes: number,
    trimmed: number,
    changedPart: StructuredToolPart,
    changedSlot: number,
    expandedOrder: readonly string[],
    removedIds: readonly string[],
  ): ControllerResult<StructuredToolPartSnapshot> {
    const expandedSet = new Set(expandedOrder);
    for (const previousId of this.#expandedOrder) {
      if (expandedSet.has(previousId)) continue;
      const previousSlot = this.#partSlots.get(previousId);
      const previousBlockKey = this.#partBlockKeys.get(previousId);
      if (previousSlot === undefined || previousBlockKey === undefined) continue;
      const previousPart = store.get(previousSlot, previousBlockKey);
      if (previousPart?.expanded === true) {
        store = store.replace(
          previousSlot,
          previousBlockKey,
          mergePart(previousPart, { expanded: false }),
        );
      }
    }
    if (changedPart.expanded === true && !expandedSet.has(changedPart.id)) {
      changedPart = mergePart(changedPart, { expanded: false });
      const replacementBlock = store.blockKeyForSlot(changedSlot);
      if (replacementBlock !== undefined)
        store = store.replace(changedSlot, replacementBlock, changedPart);
    }
    const next = Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      parts: createPartsView(store),
      bytes,
      trimmed,
      expandedCount: expandedOrder.length,
    });
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    for (const removedId of removedIds) {
      this.#partBytes.delete(removedId);
      this.#partSlots.delete(removedId);
      this.#partBlockKeys.delete(removedId);
    }
    this.#partBytes.set(changedPart.id, partByteLength(changedPart));
    const blockKey = store.blockKeyForSlot(changedSlot);
    if (blockKey === undefined) throw new Error("structured tool part block is missing");
    this.#partSlots.set(changedPart.id, changedSlot);
    this.#partBlockKeys.set(changedPart.id, blockKey);
    this.#store = store;
    this.#nextSlot = Math.max(this.#nextSlot, changedSlot + 1);
    this.#expandedOrder = [...expandedOrder];
    return committed;
  }
}

function normalizeParts(parts: readonly StructuredToolPart[]): StructuredToolPart[] {
  const result: StructuredToolPart[] = [];
  const ids = new Set<string>();
  for (const part of parts) {
    const normalized = normalizePart(part);
    if (!normalized.ok) throw new Error(normalized.error.received.join(" "));
    if (ids.has(normalized.value.id))
      throw new Error(`duplicate structured tool part ${normalized.value.id}`);
    ids.add(normalized.value.id);
    result.push(normalized.value);
  }
  return result;
}

function normalizePart(part: StructuredToolPart): ControllerResult<StructuredToolPart> {
  const commonValid =
    isIdentifier(part.id) &&
    isIdentifier(part.messageId) &&
    isIdentifier(part.callId) &&
    isStatus(part.status) &&
    (part.title === undefined || boundedText(part.title)) &&
    (part.toolName === undefined || boundedText(part.toolName)) &&
    (part.parentCallId === undefined || isIdentifier(part.parentCallId)) &&
    (part.background === undefined || typeof part.background === "boolean") &&
    (part.expanded === undefined || typeof part.expanded === "boolean");
  let payloadValid = false;
  switch (part.kind) {
    case "input":
      payloadValid = boundedText(part.input);
      break;
    case "output":
      payloadValid = boundedText(part.output);
      break;
    case "error":
      payloadValid = boundedText(part.error);
      break;
    case "progress":
      payloadValid =
        Number.isFinite(part.progress) &&
        part.progress >= 0 &&
        part.progress <= 1 &&
        (part.detail === undefined || boundedText(part.detail));
      break;
    case "tool-hint":
      payloadValid = boundedText(part.hint);
      break;
    default:
      payloadValid = false;
  }
  if (!commonValid || !payloadValid)
    return failure(
      invalidInput(
        "toolPart.part",
        "unbounded or malformed part",
        "bounded structured tool-part fields",
      ),
    );
  return success(Object.freeze({ ...part }));
}

function mergePart(
  current: StructuredToolPart,
  patch: StructuredToolPartPatch,
): StructuredToolPart {
  const base = {
    id: current.id,
    messageId: current.messageId,
    callId: current.callId,
    status: patch.status ?? current.status,
    ...(patch.title === undefined
      ? current.title === undefined
        ? {}
        : { title: current.title }
      : { title: patch.title }),
    ...(patch.toolName === undefined
      ? current.toolName === undefined
        ? {}
        : { toolName: current.toolName }
      : { toolName: patch.toolName }),
    ...(patch.parentCallId === undefined
      ? current.parentCallId === undefined
        ? {}
        : { parentCallId: current.parentCallId }
      : { parentCallId: patch.parentCallId }),
    ...(patch.background === undefined
      ? current.background === undefined
        ? {}
        : { background: current.background }
      : { background: patch.background }),
    ...(patch.expanded === undefined
      ? current.expanded === undefined
        ? {}
        : { expanded: current.expanded }
      : { expanded: patch.expanded }),
  };
  switch (current.kind) {
    case "input":
      return { ...base, kind: "input", input: patch.input ?? current.input };
    case "output":
      return { ...base, kind: "output", output: patch.output ?? current.output };
    case "error":
      return { ...base, kind: "error", error: patch.error ?? current.error };
    case "progress":
      return {
        ...base,
        kind: "progress",
        progress: patch.progress ?? current.progress,
        ...(patch.detail === undefined
          ? current.detail === undefined
            ? {}
            : { detail: current.detail }
          : { detail: patch.detail }),
      };
    case "tool-hint":
      return { ...base, kind: "tool-hint", hint: patch.hint ?? current.hint };
  }
}

function isLegalPartTransition(
  current: StructuredToolPartStatus,
  next: StructuredToolPartStatus,
): boolean {
  return (
    current === next ||
    current === "queued" ||
    (current === "running" &&
      (next === "completed" || next === "failed" || next === "cancelled")) ||
    ((current === "failed" || current === "cancelled") && next === "queued")
  );
}

function isStatus(value: string): value is StructuredToolPartStatus {
  return (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

function isIdentifier(value: string): boolean {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_STRUCTURED_TOOL_PART_ID_LENGTH
  ) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function boundedText(value: string): boolean {
  return typeof value === "string" && value.length <= MAX_STRUCTURED_TOOL_PART_TEXT_LENGTH;
}

function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error("structured tool-part bounds must be positive integers");
  return Math.min(value, maximum);
}

function partByteLength(part: StructuredToolPart): number {
  const values = [
    part.id,
    part.messageId,
    part.callId,
    part.title,
    part.toolName,
    part.parentCallId,
  ];
  if (part.kind === "input") values.push(part.input);
  if (part.kind === "output") values.push(part.output);
  if (part.kind === "error") values.push(part.error);
  if (part.kind === "progress") values.push(part.detail);
  if (part.kind === "tool-hint") values.push(part.hint);
  return values.reduce(
    (total, value) =>
      total + (value === undefined ? 0 : new TextEncoder().encode(value).byteLength),
    0,
  );
}

function retainParts(
  parts: readonly StructuredToolPart[],
  maxParts: number,
  maxBytes: number,
  maxExpanded: number,
): {
  readonly parts: readonly StructuredToolPart[];
  readonly bytes: number;
  readonly trimmed: number;
  readonly expanded: readonly string[];
} {
  const retained: StructuredToolPart[] = [];
  let bytes = 0;
  let trimmed = 0;
  const expanded: string[] = [];
  for (let index = parts.length - 1; index >= 0 && retained.length < maxParts; index -= 1) {
    const part = parts[index];
    if (part === undefined) continue;
    const size = partByteLength(part);
    if (size > maxBytes || bytes + size > maxBytes) {
      trimmed += 1;
      if (retained.length > 0) break;
      continue;
    }
    retained.push(part);
    bytes += size;
    if (part.expanded === true) expanded.push(part.id);
  }
  retained.reverse();
  expanded.reverse();
  while (expanded.length > maxExpanded) {
    const id = expanded.shift();
    if (id === undefined) break;
    const index = retained.findIndex((part) => part.id === id);
    if (index >= 0) {
      const part = retained[index];
      if (part !== undefined) retained[index] = mergePart(part, { expanded: false });
    }
  }
  return {
    parts: Object.freeze(retained),
    bytes,
    trimmed: Math.max(trimmed, parts.length - retained.length),
    expanded: Object.freeze(expanded),
  };
}
