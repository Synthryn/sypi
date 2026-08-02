/**
 * Root compatibility facade for the package-owned list surface runtime.
 *
 * Root boards still pass root-shaped spans and focus objects while their
 * callers migrate. Rendering, input decoding, focus, and hit testing live in
 * the coding-agent package; this module only translates at that boundary.
 */
import type { Density } from "@synthryn/sypi-coding-agent";
import {
  adaptLegacySurfaceItem,
  ListSurface as PackageListSurface,
} from "../../../packages/coding-agent/src/core/tui/list-surface.ts";
import type { FocusCursor as PackageFocusCursor } from "../../../packages/coding-agent/src/core/tui/list-surface-focus.ts";
import type {
  Binding,
  Intent,
  PointerHit,
} from "../../../packages/coding-agent/src/core/tui/list-surface-event.ts";
import { adaptLegacyStyledText } from "../../../packages/coding-agent/src/core/tui/span.ts";
import type { Fg } from "../../card.ts";
import type { FocusCursor, PointerPolicy } from "../focus.ts";
import type { LineBuilder } from "../layout.ts";
import type { StyledText } from "../span.ts";

export { DEFAULT_SURFACE_ROWS } from "../../../packages/coding-agent/src/core/tui/list-surface.ts";

/** Root-shaped item input retained for existing boards during migration. */
export interface SurfaceItem {
  readonly header: StyledText;
  readonly summary?: readonly StyledText[];
  readonly detail?: (width: number) => readonly StyledText[];
  readonly hint?: string;
}

/** Root-shaped constructor input retained for existing boards during migration. */
export interface ListSurfaceOptions {
  readonly id: string;
  readonly pointer: PointerPolicy;
  readonly fg: Fg;
  readonly emptyState: StyledText;
  readonly bindings?: readonly Binding[];
  readonly density?: Density;
  readonly cursor?: FocusCursor;
  readonly budget?: number;
  readonly showLegend?: boolean;
  readonly onActivate?: (index: number) => void;
  readonly onCancel?: () => void;
}

/**
 * Compatibility facade over the package runtime. No behavior is implemented
 * here: root span trees adapt on construction and item replacement only.
 */
export class ListSurface {
  readonly layer;
  readonly table;
  readonly cursor;

  private readonly implementation: PackageListSurface;

  constructor(options: ListSurfaceOptions) {
    const cursor = options.cursor as PackageFocusCursor | undefined;
    this.implementation = new PackageListSurface({
      id: options.id,
      pointer: options.pointer,
      fg: options.fg,
      emptyState: adaptLegacyStyledText(options.emptyState),
      ...(options.bindings === undefined ? {} : { bindings: options.bindings }),
      ...(options.density === undefined ? {} : { density: options.density }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(options.budget === undefined ? {} : { budget: options.budget }),
      ...(options.showLegend === undefined ? {} : { showLegend: options.showLegend }),
      ...(options.onActivate === undefined ? {} : { onActivate: options.onActivate }),
      ...(options.onCancel === undefined ? {} : { onCancel: options.onCancel }),
    });
    this.layer = this.implementation.layer;
    this.table = this.implementation.table;
    this.cursor = this.implementation.cursor;
  }

  get count(): number {
    return this.implementation.count;
  }

  setItems(items: readonly SurfaceItem[]): void {
    this.implementation.setItems(items.map(adaptLegacySurfaceItem));
  }

  apply(intent: Intent): boolean {
    return this.implementation.apply(intent);
  }

  hitTest(row: number): PointerHit {
    return this.implementation.hitTest(row);
  }

  legend(width: number): string {
    return this.implementation.legend(width);
  }

  gaps(): readonly string[] {
    return this.implementation.gaps();
  }

  builder(): LineBuilder {
    return this.implementation.builder();
  }

  stateHash(): string {
    return this.implementation.stateHash();
  }

  render(width: number): string[] {
    return this.implementation.render(width);
  }
}
