import { isKeyRelease } from "./keys.ts";
import type { CancelClaim } from "./cancel-resolver.ts";

const SGR_POINTER_PREFIX = "\x1b[<";
const SGR_POINTER_REPORT = /^(\d+);(\d+);(\d+)([Mm])$/;

/** Amount of pointer input accepted by one focused input layer. */
export type PointerPolicy = "none" | "click-only" | "full";

export interface TuiKeyInputEvent {
  readonly type: "key";
  readonly data: string;
}

interface TuiPointerEventBase {
  readonly type: "pointer";
  /** Zero-based terminal column. */
  readonly column: number;
  /** Zero-based terminal row. */
  readonly row: number;
  readonly rawButton: number;
  readonly data: string;
}

export type TuiPointerInputEvent =
  | (TuiPointerEventBase & { readonly action: "press"; readonly button: number })
  | (TuiPointerEventBase & { readonly action: "release"; readonly button: number })
  | (TuiPointerEventBase & { readonly action: "move"; readonly button: number })
  | (TuiPointerEventBase & { readonly action: "wheel"; readonly delta: -1 | 1 });

/** One terminal input after package-owned protocol decoding. */
export type TuiInputEvent = TuiKeyInputEvent | TuiPointerInputEvent;

/** Typed input contract supplied by a component that accepts pointer input. */
export interface TuiInputLayer {
  readonly pointerPolicy: PointerPolicy;
  readonly wantsKeyRelease?: boolean | undefined;
  /**
   * Transitional opt-in for a component that predates rendered regions. TUI
   * surfaces should publish regions instead; raw pointer events stay isolated
   * from ordinary keyboard handlers either way.
   */
  readonly directPointer?: boolean | undefined;
  handleInput(event: TuiInputEvent): void;
}

/** Minimum component shape needed by the input authority. */
export interface TuiInputOwner {
  readonly cancelClaim?: CancelClaim;
  readonly inputLayer?: TuiInputLayer;
  readonly wantsKeyRelease?: boolean;
  handleInput?(data: string): void;
}

export type InputDispatchResult = "delivered" | "filtered" | "unhandled";

/** Decode one complete SGR-1006 report. Non-pointer input and malformed reports return undefined. */
export function decodePointerInput(data: string): TuiPointerInputEvent | undefined {
  if (!data.startsWith(SGR_POINTER_PREFIX)) return undefined;
  const match = SGR_POINTER_REPORT.exec(data.slice(SGR_POINTER_PREFIX.length));
  if (!match) return undefined;

  const rawButtonText = match[1];
  const wireColumnText = match[2];
  const wireRowText = match[3];
  const suffix = match[4];
  if (rawButtonText === undefined || wireColumnText === undefined || wireRowText === undefined)
    return undefined;

  const rawButton = Number(rawButtonText);
  const wireColumn = Number(wireColumnText);
  const wireRow = Number(wireRowText);
  if (
    !Number.isSafeInteger(rawButton) ||
    !Number.isSafeInteger(wireColumn) ||
    !Number.isSafeInteger(wireRow) ||
    (rawButton & 0x80) !== 0 ||
    wireColumn < 1 ||
    wireRow < 1
  ) {
    return undefined;
  }

  const base = {
    type: "pointer" as const,
    column: wireColumn - 1,
    row: wireRow - 1,
    rawButton,
    data,
  };
  if ((rawButton & 64) !== 0) {
    const direction = rawButton & 3;
    // SGR uses 66/67 for horizontal wheel input. Trackpads can emit those
    // during a diagonal gesture; treating them as 64/65 makes menus jump.
    if (direction > 1) return undefined;
    return { ...base, action: "wheel", delta: direction === 0 ? -1 : 1 };
  }

  const button = rawButton & 3;
  if (suffix === "m") return { ...base, action: "release", button };
  if ((rawButton & 32) !== 0) return { ...base, action: "move", button };
  return { ...base, action: "press", button };
}

export function acceptsPointer(policy: PointerPolicy, event: TuiPointerInputEvent): boolean {
  // Shift-click belongs to terminal text selection, never application chrome.
  if ((event.rawButton & 4) !== 0) return false;
  if (policy === "none") return false;
  // Wheel scrolls the focused viewport under click-only tracking too: a
  // two-finger/middle-wheel scroll arrives as a button report, and click-only
  // surfaces (e.g. the transcript) must be able to scroll without arming
  // any-motion. Plain motion still requires a "full" lease.
  if (event.action === "move") return policy === "full";
  return true;
}

/** Sole input owner and terminal-event dispatch point for one TUI. */
export class InputAuthority<Owner extends TuiInputOwner> {
  private currentOwner: Owner | null = null;

  get owner(): Owner | null {
    return this.currentOwner;
  }

  setOwner(owner: Owner | null): void {
    this.currentOwner = owner;
  }

  /** Dispatch a previously decoded pointer report without parsing it again. */
  dispatchPointer(event: TuiPointerInputEvent, policy?: PointerPolicy): InputDispatchResult {
    const owner = this.currentOwner;
    if (owner === null) return "unhandled";
    const layer = owner.inputLayer;
    if (layer === undefined || !acceptsPointer(policy ?? layer.pointerPolicy, event))
      return "filtered";
    layer.handleInput(event);
    return "delivered";
  }

  /** Dispatch ordinary keyboard data. Pointer reports are never accepted here. */
  dispatchKey(data: string): InputDispatchResult {
    const owner = this.currentOwner;
    if (owner === null) return "unhandled";

    const layer = owner.inputLayer;
    const wantsKeyRelease = layer?.wantsKeyRelease ?? owner.wantsKeyRelease ?? false;
    if (isKeyRelease(data) && !wantsKeyRelease) return "filtered";
    if (layer !== undefined) {
      layer.handleInput({ type: "key", data });
      return "delivered";
    }
    if (owner.handleInput !== undefined) {
      owner.handleInput(data);
      return "delivered";
    }
    return "unhandled";
  }

  dispatch(data: string): InputDispatchResult {
    if (data.startsWith(SGR_POINTER_PREFIX)) {
      const event = decodePointerInput(data);
      // A malformed report is pointer noise, never keyboard input: drop it.
      if (event === undefined) return "filtered";
      return this.dispatchPointer(event);
    }
    return this.dispatchKey(data);
  }
}
