import type { LayoutDiagnostic, LayoutNode, LayoutRect, LayoutRequest } from "./layout.ts";

export interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

export interface RationalRect {
  readonly x: Rational;
  readonly y: Rational;
  readonly width: Rational;
  readonly height: Rational;
}

export interface IntRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface Track {
  readonly node: LayoutNode;
  readonly marginBefore: number;
  readonly marginAfter: number;
  readonly min: Rational;
  readonly max: Rational | null;
  readonly grow: Rational;
  readonly shrink: Rational;
  readonly basis: Rational;
  size: Rational;
  frozen: boolean;
}

export interface LayoutContext {
  readonly request: LayoutRequest;
  readonly placements: MutablePlacement[];
  readonly diagnostics: LayoutDiagnostic[];
  readonly activeConditions: string[];
  placementOrder: number;
  nodeCount: number;
}

export interface MutablePlacement {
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
