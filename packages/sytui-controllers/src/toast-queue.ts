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

/** Semantic tones understood by the framework's transient feedback surfaces. */
export type ToastQueueTone = "danger" | "info" | "success" | "warning";

export const MAX_TOAST_QUEUE_ITEMS = 64;
export const DEFAULT_TOAST_QUEUE_ITEMS = 5;
export const MAX_TOAST_QUEUE_ID_LENGTH = 256;
export const MAX_TOAST_QUEUE_TITLE_LENGTH = 4_096;
export const MAX_TOAST_QUEUE_MESSAGE_LENGTH = 65_536;
export const MAX_TOAST_QUEUE_DESCRIPTION_LENGTH = 65_536;

/** A serializable notification that can be rendered by any toast surface. */
export interface ToastQueueItem {
  readonly id: string;
  readonly message: string;
  readonly title?: string;
  readonly description?: string;
  readonly tone?: ToastQueueTone;
  readonly dismissible?: boolean;
  readonly loading?: boolean;
}

export interface ToastQueueControllerOptions {
  readonly items?: readonly ToastQueueItem[];
  readonly maxItems?: number;
}

export interface ToastQueueSnapshot extends ControllerSnapshot {
  readonly kind: "toast-queue";
  readonly items: readonly ToastQueueItem[];
  readonly maxItems: number;
  /** Number of items removed explicitly since construction. */
  readonly dismissed: number;
  /** Number of oldest items evicted to satisfy `maxItems`. */
  readonly evicted: number;
}

type ToastQueueCommand =
  | Readonly<{
      readonly kind: "dismiss";
      readonly commandId: string;
      readonly id?: string;
      readonly index?: number;
    }>
  | Readonly<{ readonly kind: "clear"; readonly commandId: string }>;

/**
 * Bounded notification state with deterministic lifecycle operations.
 * Expiration is deliberately caller-owned so tests and hosts do not depend on
 * a wall clock; an app can call `dismiss` from its own timer or event loop.
 */
export class ToastQueueController extends ControllerBase<ToastQueueSnapshot> {
  constructor(options: ToastQueueControllerOptions = {}) {
    const maxItems = boundedMaximum(options.maxItems ?? DEFAULT_TOAST_QUEUE_ITEMS);
    const normalized = retainNewest(normalizeItems(options.items ?? []), maxItems);
    super(
      Object.freeze({
        kind: "toast-queue" as const,
        revision: 0n,
        status: "active" as const,
        items: normalized.items,
        maxItems,
        dismissed: 0,
        evicted: normalized.evicted,
      }),
    );
  }

  /** Add one or more notifications, evicting the oldest items at capacity. */
  enqueue(item: ToastQueueItem): ControllerResult<ToastQueueSnapshot>;
  enqueue(items: readonly ToastQueueItem[]): ControllerResult<ToastQueueSnapshot>;
  enqueue(
    itemOrItems: ToastQueueItem | readonly ToastQueueItem[],
  ): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.enqueue");
    if (!active.ok) return active;
    const candidates = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems];
    if (candidates.length === 0) return success(this.snapshot);
    try {
      const normalized = normalizeItems(candidates);
      const ids = new Set<string>(this.snapshot.items.map((item) => item.id));
      for (const item of normalized) {
        if (ids.has(item.id)) throw new Error("duplicate toast ID");
        ids.add(item.id);
      }
      const retained = retainNewest(
        [...this.snapshot.items, ...normalized],
        this.snapshot.maxItems,
      );
      const evicted = this.snapshot.evicted + retained.evicted;
      return this.commitSnapshot(retained.items, this.snapshot.dismissed, evicted);
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "toast-queue.enqueue",
          describeCause(cause),
          "unique notifications with bounded text and IDs",
        ),
      );
    }
  }

  /** Replace the queue atomically, retaining the newest items at capacity. */
  replace(items: readonly ToastQueueItem[]): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.replace");
    if (!active.ok) return active;
    try {
      const retained = retainNewest(normalizeItems(items), this.snapshot.maxItems);
      return this.commitSnapshot(
        retained.items,
        this.snapshot.dismissed,
        this.snapshot.evicted + retained.evicted,
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "toast-queue.replace",
          describeCause(cause),
          "unique notifications with bounded text and IDs",
        ),
      );
    }
  }

  /** Dismiss one notification by its stable caller-owned identity. */
  dismiss(id: string): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.dismiss");
    if (!active.ok) return active;
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_TOAST_QUEUE_ID_LENGTH) {
      return failure(invalidInput("toast-queue.dismiss", id, "a bounded toast ID"));
    }
    const index = this.snapshot.items.findIndex((item) => item.id === id);
    if (index < 0) return success(this.snapshot);
    return this.dismissIndex(index);
  }

  /** Dismiss the oldest visible notification, if one exists. */
  dismissOldest(): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.dismiss-oldest");
    if (!active.ok) return active;
    return this.snapshot.items.length === 0 ? success(this.snapshot) : this.dismissIndex(0);
  }

  /** Remove all notifications while keeping the controller reusable. */
  clear(): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.clear");
    if (!active.ok) return active;
    if (this.snapshot.items.length === 0) return success(this.snapshot);
    return this.commitSnapshot(
      [],
      this.snapshot.dismissed + this.snapshot.items.length,
      this.snapshot.evicted,
    );
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<ToastQueueSnapshot>> {
    const active = this.active("toast-queue.dispatch");
    if (!active.ok) return active;
    const command = toastQueueCommand(input);
    if (!command.ok) return command;
    const before = this.snapshot.revision;
    const result =
      command.value.kind === "clear" ? this.clear() : this.dismissCommand(command.value);
    if (!result.ok) return result;
    return success(
      Object.freeze({
        commandId: command.value.commandId,
        changed: result.value.revision !== before,
        activated: command.value.kind === "dismiss" || command.value.kind === "clear",
        snapshot: result.value,
      }),
    );
  }

  private dismissCommand(
    command: Extract<ToastQueueCommand, { readonly kind: "dismiss" }>,
  ): ControllerResult<ToastQueueSnapshot> {
    if (command.id !== undefined) return this.dismiss(command.id);
    if (command.index !== undefined) {
      if (
        !isFiniteInteger(command.index) ||
        command.index < 0 ||
        command.index >= this.snapshot.items.length
      ) {
        return failure(
          invalidInput("toast-queue.dismiss", String(command.index), "an existing toast index"),
        );
      }
      return this.dismissIndex(command.index);
    }
    return this.dismissOldest();
  }

  private dismissIndex(index: number): ControllerResult<ToastQueueSnapshot> {
    const items = this.snapshot.items.slice();
    items.splice(index, 1);
    return this.commitSnapshot(items, this.snapshot.dismissed + 1, this.snapshot.evicted);
  }

  private commitSnapshot(
    items: readonly ToastQueueItem[],
    dismissed: number,
    evicted: number,
  ): ControllerResult<ToastQueueSnapshot> {
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        items: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
        dismissed,
        evicted,
      }),
    );
  }
}

function toastQueueCommand(input: ControllerInput): ControllerResult<ToastQueueCommand> {
  if (input.kind === "command") {
    if (input.commandId === "toast-queue.clear") {
      return success({ kind: "clear", commandId: input.commandId });
    }
    if (input.commandId === "toast-queue.dismiss" || input.commandId === "toast.dismiss") {
      if (input.text !== undefined)
        return success({ kind: "dismiss", commandId: input.commandId, id: input.text });
      return success({ kind: "dismiss", commandId: input.commandId, index: input.index });
    }
    if (input.commandId === "toast-queue.dismiss-oldest") {
      return success({ kind: "dismiss", commandId: input.commandId });
    }
    return failure(invalidInput("toast-queue.command", input.commandId, "a toast queue command"));
  }
  if (input.kind === "keyboard") {
    if (input.key === "Escape")
      return success({ kind: "dismiss", commandId: "toast-queue.dismiss-oldest" });
    return failure(invalidInput("toast-queue.keyboard", input.key, "Escape"));
  }
  if (input.gesture === "activate" || input.gesture === "context") {
    return success({ kind: "dismiss", commandId: "toast-queue.dismiss", index: input.index });
  }
  return failure(invalidInput("toast-queue.pointer", input.gesture, "activate or context"));
}

function normalizeItems(items: readonly ToastQueueItem[]): readonly ToastQueueItem[] {
  const normalized: ToastQueueItem[] = [];
  const ids = new Set<string>();
  for (const item of items) {
    const candidate = normalizeItem(item);
    if (ids.has(candidate.id)) throw new Error("duplicate toast ID");
    ids.add(candidate.id);
    normalized.push(candidate);
  }
  return Object.freeze(normalized);
}

function normalizeItem(item: ToastQueueItem): ToastQueueItem {
  if (item === null || typeof item !== "object") throw new Error("toast must be an object");
  if (
    typeof item.id !== "string" ||
    item.id.length === 0 ||
    item.id.length > MAX_TOAST_QUEUE_ID_LENGTH
  ) {
    throw new Error("toast IDs must be non-empty and bounded");
  }
  if (
    typeof item.message !== "string" ||
    item.message.length === 0 ||
    item.message.length > MAX_TOAST_QUEUE_MESSAGE_LENGTH
  ) {
    throw new Error("toast messages must be non-empty and bounded");
  }
  if (
    item.title !== undefined &&
    (typeof item.title !== "string" || item.title.length > MAX_TOAST_QUEUE_TITLE_LENGTH)
  ) {
    throw new Error("toast titles must be bounded strings");
  }
  if (
    item.description !== undefined &&
    (typeof item.description !== "string" ||
      item.description.length > MAX_TOAST_QUEUE_DESCRIPTION_LENGTH)
  ) {
    throw new Error("toast descriptions must be bounded strings");
  }
  if (item.tone !== undefined && !isTone(item.tone)) throw new Error("toast tone is not supported");
  if (item.dismissible !== undefined && typeof item.dismissible !== "boolean") {
    throw new Error("toast dismissible must be a boolean");
  }
  if (item.loading !== undefined && typeof item.loading !== "boolean") {
    throw new Error("toast loading must be a boolean");
  }
  return Object.freeze({
    id: item.id,
    message: item.message,
    ...(item.title === undefined ? {} : { title: item.title }),
    ...(item.description === undefined ? {} : { description: item.description }),
    ...(item.tone === undefined ? {} : { tone: item.tone }),
    ...(item.dismissible === undefined ? {} : { dismissible: item.dismissible }),
    ...(item.loading === undefined ? {} : { loading: item.loading }),
  });
}

function retainNewest(
  items: readonly ToastQueueItem[],
  maxItems: number,
): { readonly items: readonly ToastQueueItem[]; readonly evicted: number } {
  const evicted = Math.max(0, items.length - maxItems);
  return {
    items: Object.freeze(items.slice(evicted)),
    evicted,
  };
}

function boundedMaximum(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_TOAST_QUEUE_ITEMS) {
    throw new Error(`maxItems must be between 1 and ${MAX_TOAST_QUEUE_ITEMS}`);
  }
  return value;
}

function isTone(value: unknown): value is ToastQueueTone {
  return value === "danger" || value === "info" || value === "success" || value === "warning";
}
