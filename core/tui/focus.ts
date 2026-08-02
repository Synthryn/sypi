/**
 * sypi-core/tui/focus — who owns input, at every moment.
 *
 * A layer stack answers "which surface receives this intent"; a cursor answers
 * "which item inside it is focused". Both record which device last moved
 * focus, so a surface can tell an operated state from a read one without
 * asking the device.
 *
 * Pointer policy is a property of a layer, which is how the inline transcript
 * is kept off the mouse path structurally: it is the base layer, and its policy
 * is `none`, so a pointer intent addressed to it is dropped by the router
 * rather than by every call site remembering not to send one.
 */
import type {
  InputSource,
  Intent,
} from "../../packages/coding-agent/src/core/tui/list-surface-event.ts";

/** How much pointer input a layer accepts. */
export type PointerPolicy = "none" | "click" | "full";

export interface FocusLayer {
  readonly id: string;
  readonly pointer: PointerPolicy;
}

/** The base layer: the inline transcript, which never receives pointer input. */
export const TRANSCRIPT_LAYER: FocusLayer = { id: "transcript", pointer: "none" };

/** Where an intent goes, and why it was dropped when it was. */
export type FocusRoute =
  | { readonly to: "global"; readonly layer: undefined; readonly reason: "" }
  | { readonly to: "layer"; readonly layer: FocusLayer; readonly reason: "" }
  | { readonly to: "dropped"; readonly layer: FocusLayer; readonly reason: string };

/** Pointer intents a `click`-only layer still refuses (motion-derived ones). */
const MOTION_INTENTS: ReadonlySet<Intent["kind"]> = new Set(["move", "point"]);

/**
 * The layer stack. There is always an owner — the base layer cannot be popped —
 * so "who has focus" has an answer at every moment, including before anything
 * has been mounted.
 */
export class FocusStack {
  private readonly layers: Array<{ readonly layer: FocusLayer }>;

  constructor(base: FocusLayer = TRANSCRIPT_LAYER) {
    this.layers = [{ layer: base }];
  }

  get owner(): FocusLayer {
    // The base layer is never popped, so this index always resolves.
    return this.layers[this.layers.length - 1]?.layer ?? TRANSCRIPT_LAYER;
  }

  get depth(): number {
    return this.layers.length;
  }

  ids(): readonly string[] {
    return this.layers.map(({ layer }) => layer.id);
  }

  /** True when `id` currently owns input. */
  owns(id: string): boolean {
    return this.owner.id === id;
  }

  /**
   * Push a layer and return its pop. The pop also removes anything pushed
   * above it — a surface closing takes the surfaces it opened with it — and is
   * idempotent, so a double dispose is harmless.
   */
  push(layer: FocusLayer): () => void {
    const entry = { layer };
    this.layers.push(entry);
    let popped = false;
    return (): void => {
      if (popped) return;
      popped = true;
      const at = this.layers.indexOf(entry);
      if (at > 0) this.layers.splice(at);
    };
  }

  /**
   * Where `intent` goes. Abort is resolved before the stack is consulted, so it
   * reaches the host from any focus state; every other intent goes to the owner
   * unless the owner's pointer policy refuses it.
   */
  route(intent: Intent): FocusRoute {
    if (intent.kind === "abort") return { to: "global", layer: undefined, reason: "" };
    const layer = this.owner;
    if (intent.source !== "pointer") return { to: "layer", layer, reason: "" };
    if (layer.pointer === "none") {
      return { to: "dropped", layer, reason: `${layer.id} takes no pointer input` };
    }
    if (layer.pointer === "click" && MOTION_INTENTS.has(intent.kind)) {
      return { to: "dropped", layer, reason: `${layer.id} takes clicks only` };
    }
    return { to: "layer", layer, reason: "" };
  }
}

export interface FocusCursorOptions {
  /** Wrap past the ends instead of clamping (default false). */
  readonly wrap?: boolean;
  /** Rows one `page` intent moves (default 10). */
  readonly page?: number;
  /** Clock seam so `movedAt` is deterministic under test. */
  readonly now?: () => number;
}

/**
 * The focused item inside one layer, plus which device last moved it.
 *
 * Expansion follows focus by construction: `isExpanded` is true for the focused
 * item whichever device focused it, so keyboard stepping and pointer hover open
 * the same card without either being special-cased. A surface that also wants
 * sticky expansion pins an index on top.
 */
export class FocusCursor {
  private itemCount: number;
  private cursor = 0;
  private lastSource: InputSource | undefined;
  private lastMovedAt = 0;
  private readonly pinned = new Set<number>();
  private readonly wrap: boolean;
  private readonly pageSize: number;
  private readonly clock: () => number;

  constructor(count: number, options: FocusCursorOptions = {}) {
    this.itemCount = Math.max(0, Math.floor(count));
    this.wrap = options.wrap ?? false;
    this.pageSize = Math.max(1, Math.floor(options.page ?? 10));
    this.clock = options.now ?? Date.now;
  }

  get count(): number {
    return this.itemCount;
  }

  get index(): number {
    return this.cursor;
  }

  /** The device that last moved focus, or undefined before anything did. */
  get source(): InputSource | undefined {
    return this.lastSource;
  }

  get movedAt(): number {
    return this.lastMovedAt;
  }

  /** Resize the list, clamping the cursor and dropping pins past the new end. */
  setCount(count: number): void {
    this.itemCount = Math.max(0, Math.floor(count));
    this.cursor = this.clamp(this.cursor);
    const stale = Array.from(this.pinned).filter((pin) => pin >= this.itemCount);
    for (const pin of stale) this.pinned.delete(pin);
  }

  move(delta: number, source: InputSource): boolean {
    return this.settle(this.step(this.cursor + Math.trunc(delta)), source);
  }

  /** Focus an item by index — the pointer's form of {@link move}. */
  point(index: number, source: InputSource): boolean {
    if (!Number.isFinite(index)) return false;
    return this.settle(this.clamp(Math.trunc(index)), source);
  }

  first(source: InputSource): boolean {
    return this.settle(0, source);
  }

  last(source: InputSource): boolean {
    return this.settle(this.clamp(this.itemCount - 1), source);
  }

  /**
   * Apply one decoded intent. The single entry point both devices use, so a
   * surface never branches on the source to move its own cursor.
   * Returns true when focus changed.
   */
  apply(intent: Intent): boolean {
    switch (intent.kind) {
      case "move":
        return this.move(intent.delta, intent.source);
      case "page":
        return this.move(intent.delta * this.pageSize, intent.source);
      case "first":
        return this.first(intent.source);
      case "last":
        return this.last(intent.source);
      case "point":
        return intent.index === undefined ? false : this.point(intent.index, intent.source);
      case "activate":
        // A pointer commits on the item it names, so focus lands there first.
        return intent.index === undefined ? false : this.point(intent.index, intent.source);
      case "pin":
        this.togglePin(intent.index ?? this.cursor);
        return false;
      default:
        return false;
    }
  }

  /** True when item `index` renders expanded — focused, or pinned open. */
  isExpanded(index: number): boolean {
    return this.itemCount > 0 && (index === this.cursor || this.pinned.has(index));
  }

  togglePin(index: number): void {
    if (index < 0 || index >= this.itemCount) return;
    if (!this.pinned.delete(index)) this.pinned.add(index);
  }

  pins(): readonly number[] {
    return [...this.pinned].toSorted((a, b) => a - b);
  }

  private clamp(index: number): number {
    if (this.itemCount === 0) return 0;
    return Math.min(Math.max(0, index), this.itemCount - 1);
  }

  private step(index: number): number {
    if (this.itemCount === 0) return 0;
    if (!this.wrap) return this.clamp(index);
    const n = this.itemCount;
    return ((index % n) + n) % n;
  }

  private settle(next: number, source: InputSource): boolean {
    this.lastSource = source;
    this.lastMovedAt = this.clock();
    if (next === this.cursor) return false;
    this.cursor = next;
    return true;
  }
}
