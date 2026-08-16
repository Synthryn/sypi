/** Semantic pointer event delivered to one region from the rendered frame. */
export type PointerIntent = {
  /** Copy mode turns a clean click into a no-op instead of an app action. */
  readonly copyMode?: boolean;
} & (
  | {
      readonly kind: "hover";
      readonly column: number;
      readonly row: number;
    }
  | {
      readonly kind: "activate";
      readonly column: number;
      readonly row: number;
    }
  | {
      readonly kind: "dismiss";
      readonly column: number;
      readonly row: number;
    }
  | {
      readonly kind: "scroll";
      readonly column: number;
      readonly row: number;
      readonly delta: -1 | 1;
    }
  | {
      readonly kind: "drag";
      readonly phase: "move" | "end";
      readonly column: number;
      readonly row: number;
    }
);

/** A hit-testable rectangle relative to its component's rendered output. */
export interface RenderedRegion {
  /** Stable within one component render. Used only for diagnostics. */
  readonly id: string;
  /** Stable across renders while a drag remains captured. */
  readonly captureKey?: string;
  /** Zero-based component-local column. */
  readonly column: number;
  /** Zero-based component-local row. */
  readonly row: number;
  /** Number of terminal columns covered by this region. */
  readonly width: number;
  /** Number of terminal rows covered by this region. */
  readonly height: number;
  /**
   * This fallback region accepts wheel input only and may request wheel
   * reporting while a keyboard-only component retains focus.
   */
  readonly wheelOnly?: boolean;
  /**
   * This passive region accepts left-button activation without claiming
   * hover, wheel, or keyboard ownership.
   */
  readonly clickOnly?: boolean;
  /**
   * Opts into drag capture: while a drag is captured on this region, pointer
   * tracking upgrades so motion-while-held reports keep reaching it (used by
   * text-selection surfaces). Regions without this stay click-only.
   */
  readonly supportsDrag?: boolean;
  /**
   * The single surface that owns application text selection in copy mode.
   * Overlapping action regions remain available outside that mode.
   */
  readonly textSelectionSurface?: boolean;
  /**
   * Hold a left-button activation until release returns to this region.
   * Click-only regions use this behavior by default; drag regions still begin
   * on press so text selection can start without latency.
   */
  readonly activateOnRelease?: boolean;
  /** Receives a semantic intent after frame hit testing. */
  handlePointer(intent: PointerIntent): void;
}

/** Rendered size reported by components that own terminal-anchored overlays. */
export interface RenderedBounds {
  readonly width: number;
  readonly height: number;
}

/** Render-time publisher. Context offsets are structural, never hand-counted input offsets. */
export interface RenderContext {
  /** Publish a region relative to this context's origin. */
  publish(region: RenderedRegion): void;
  /** Translate a child context by rendered rows and columns. */
  offset(rows: number, columns?: number): RenderContext;
  /** Record rendered size for a component-anchored overlay. */
  setBounds?(bounds: RenderedBounds, anchor?: object): void;
}
