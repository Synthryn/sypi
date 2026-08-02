/**
 * sypi-core/tui/shell/overlay — the layer host: which surface owns input, and
 * what the terminal is asked to report while it does.
 *
 * Mouse tracking is derived from the owning layer's pointer policy rather than
 * armed by each surface that wants it. That is what keeps the inline transcript
 * off the mouse path in practice and not only in the router: the base layer's
 * policy is `none`, so with nothing mounted the terminal is never asked for
 * mouse reports at all, and its own selection and copy keep working.
 *
 * A `full` layer asks for any-motion reporting (wheel, hover, drag, click); a
 * `click` layer asks for click reporting only, because any-motion swallows a
 * touch terminal's native tap-scroll and long-press-copy gestures.
 */
import { FocusStack } from "../../../packages/coding-agent/src/core/tui/list-surface-focus.ts";
import {
  MOUSE_TRACKING_OFF,
  MOUSE_TRACKING_OFF_CLICK,
  MOUSE_TRACKING_ON,
  MOUSE_TRACKING_ON_CLICK,
  type MouseTerminal,
} from "../mouse.ts";
import type { ListSurface } from "./surface.ts";

/** What the terminal is currently asked to report. */
export type TrackingMode = "off" | "click" | "full";

const TRACKING_ON: Readonly<Record<TrackingMode, string>> = {
  off: "",
  click: MOUSE_TRACKING_ON_CLICK,
  full: MOUSE_TRACKING_ON,
};

const TRACKING_OFF: Readonly<Record<TrackingMode, string>> = {
  off: "",
  click: MOUSE_TRACKING_OFF_CLICK,
  full: MOUSE_TRACKING_OFF,
};

export interface ShellHostOptions {
  /** The base surface — the inline transcript. Never popped. */
  readonly base: ListSurface;
  /** The terminal write surface; absent → tracking sequences are skipped. */
  readonly terminal?: MouseTerminal | undefined;
}

/**
 * The mounted-surface stack. Always has an owner, so "who has focus" and
 * "what is the terminal reporting" both have an answer before anything mounts.
 */
export class ShellHost {
  readonly stack: FocusStack;

  private readonly base: ListSurface;
  private readonly mounted: ListSurface[] = [];
  private readonly write: ((data: string) => void) | undefined;
  private tracking: TrackingMode = "off";
  private disposed = false;

  constructor(options: ShellHostOptions) {
    this.base = options.base;
    this.stack = new FocusStack(options.base.layer);
    const { terminal } = options;
    this.write =
      terminal !== undefined && typeof terminal.write === "function"
        ? (data): void => terminal.write(data)
        : undefined;
    this.retrack();
  }

  /** The surface that owns input right now. */
  get owner(): ListSurface {
    return this.mounted[this.mounted.length - 1] ?? this.base;
  }

  get depth(): number {
    return this.stack.depth;
  }

  get trackingMode(): TrackingMode {
    return this.tracking;
  }

  /**
   * Push a surface and return its unmount. The unmount also removes anything
   * mounted above it and is idempotent, so a double dispose is harmless.
   * Tracking rolls back if the push itself fails, never leaving it armed.
   */
  mount(surface: ListSurface): () => void {
    const pop = this.stack.push(surface.layer);
    this.mounted.push(surface);
    try {
      this.retrack();
    } catch (error) {
      this.drop(surface, pop);
      throw error;
    }
    let unmounted = false;
    return (): void => {
      if (unmounted) return;
      unmounted = true;
      this.drop(surface, pop);
    };
  }

  /** Unmount everything and turn tracking off. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mounted.length = 0;
    this.setTracking("off");
  }

  private drop(surface: ListSurface, pop: () => void): void {
    const at = this.mounted.indexOf(surface);
    if (at >= 0) this.mounted.splice(at);
    pop();
    this.retrack();
  }

  /** Bring tracking in line with the owning layer's pointer policy. */
  private retrack(): void {
    if (this.disposed) return;
    const { pointer } = this.owner.layer;
    this.setTracking(pointer === "full" ? "full" : pointer === "click" ? "click" : "off");
  }

  private setTracking(next: TrackingMode): void {
    if (next === this.tracking) return;
    const previous = this.tracking;
    this.tracking = next;
    if (this.write === undefined) return;
    if (previous !== "off") this.write(TRACKING_OFF[previous]);
    if (next !== "off") this.write(TRACKING_ON[next]);
  }
}
