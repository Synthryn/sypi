export { solveLayout } from "./layout-solver.ts";

export type LayoutAxis = "row" | "column";
export type LayoutOverflow = "visible" | "clip" | "scroll";
export type LayoutAlignment = "start" | "center" | "end" | "stretch" | "space-between";

export type LayoutLength =
  | Readonly<{ readonly kind: "fixed"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly value: string }>
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "flex"; readonly grow: string; readonly shrink?: string }>;

export interface LayoutInsets {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

export interface LayoutIntrinsicSize {
  readonly width: number;
  readonly height: number;
}

export interface LayoutNode {
  readonly id: string;
  readonly direction?: LayoutAxis;
  readonly reverse?: boolean;
  readonly width?: LayoutLength;
  readonly height?: LayoutLength;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly minHeight?: number;
  readonly maxHeight?: number;
  readonly margin?: LayoutInsets;
  readonly padding?: LayoutInsets;
  readonly border?: LayoutInsets;
  readonly gap?: number;
  readonly justify?: LayoutAlignment;
  readonly align?: LayoutAlignment;
  readonly overflow?: LayoutOverflow;
  readonly scroll?: Readonly<{ readonly columns?: number; readonly rows?: number }>;
  readonly intrinsic?: LayoutIntrinsicSize;
  readonly children?: readonly LayoutNode[];
}

export interface LayoutViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface LayoutCondition {
  readonly name: string;
  readonly minColumns?: number;
  readonly maxColumns?: number;
  readonly minRows?: number;
  readonly maxRows?: number;
}

export interface LayoutOverlay {
  readonly id: string;
  readonly ownerId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
  readonly clipToOwner?: boolean;
}

export interface LayoutRequest {
  readonly viewport: LayoutViewport;
  readonly root: LayoutNode;
  readonly conditions?: readonly LayoutCondition[];
  readonly overlays?: readonly LayoutOverlay[];
}

export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LayoutPlacement {
  readonly id: string;
  readonly ownerId: string | null;
  readonly rect: LayoutRect;
  readonly contentRect: LayoutRect;
  readonly clippedRect: LayoutRect | null;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
}

export interface LayoutDiagnostic {
  readonly code: "LAYOUT_PERCENTAGE_AUTO" | "LAYOUT_CLAMPED";
  readonly nodeId: string;
  readonly axis: "width" | "height" | null;
}

export interface LayoutResult {
  readonly viewport: LayoutViewport;
  readonly placements: readonly LayoutPlacement[];
  readonly activeConditions: readonly string[];
  readonly diagnostics: readonly LayoutDiagnostic[];
  readonly canonicalJson: string;
  readonly semanticHash: string;
}

export function fixed(value: number): LayoutLength {
  return Object.freeze({ kind: "fixed", value });
}

export function percent(value: string): LayoutLength {
  return Object.freeze({ kind: "percent", value });
}

export function auto(): LayoutLength {
  return Object.freeze({ kind: "auto" });
}

export function flex(grow: string, shrink = "1"): LayoutLength {
  return Object.freeze({ kind: "flex", grow, shrink });
}
