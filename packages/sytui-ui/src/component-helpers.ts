import type {
  UIActionBinding,
  UIKey,
  UIPaintStyle,
  UISemantics,
  UILayoutStyle,
  UIStyle,
} from "@sytui/jsx";

export function cells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({
    kind: "cells",
    value: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0,
  });
}

export function fraction(
  weight: number,
): Readonly<{ readonly kind: "fraction"; readonly weight: number }> {
  return Object.freeze({ kind: "fraction", weight: Math.max(1, Math.floor(weight)) });
}

export function mergeLayout(style: UIStyle | undefined, patch: UILayoutStyle): UIStyle {
  return {
    ...style,
    layout: { ...style?.layout, ...patch },
  };
}

export function mergeInteraction(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly disabled: boolean; readonly focusable: boolean }>,
): UIStyle {
  return {
    ...style,
    interaction: { ...style?.interaction, ...patch },
  };
}

export function closedOverlayStyle(): UIStyle {
  return {
    layout: {
      direction: "column",
      width: cells(0),
      height: cells(0),
      gap: 0,
      padding: 0,
      overflow: "clip",
    },
    interaction: { disabled: true, focusable: false, pointerEvents: "none" },
  };
}

export function disableBindings(
  bindings: readonly UIActionBinding[] | undefined,
): readonly UIActionBinding[] | undefined {
  return bindings === undefined
    ? undefined
    : Object.freeze(bindings.map((binding) => Object.freeze({ ...binding, disabled: true })));
}

export function mergePaint(style: UIStyle | undefined, patch: UIPaintStyle): UIStyle {
  return { ...style, paint: { ...style?.paint, ...patch } };
}

export function appendEmphasis(
  emphasis: UIPaintStyle["emphasis"],
  value: NonNullable<UIPaintStyle["emphasis"]>[number],
): NonNullable<UIPaintStyle["emphasis"]> {
  return emphasis?.includes(value) === true
    ? emphasis
    : Object.freeze([...(emphasis ?? []), value]);
}

export function withRole(
  semantics: UISemanticsPatch | undefined,
  role: UISemantics["role"],
  fallbackName: string,
): UISemantics {
  return { ...semantics, role, name: semantics?.name ?? fallbackName };
}

export type UISemanticsPatch = Omit<UISemantics, "role">;

/** Preserve caller relationships while adding component-owned semantic targets. */
export function withRelationships(
  semantics: UISemanticsPatch | undefined,
  targets: readonly UIKey[],
): UISemanticsPatch {
  if (targets.length === 0) return semantics ?? {};
  const relationships = [...(semantics?.relationships ?? [])];
  for (const target of targets) {
    if (!relationships.some((candidate) => String(candidate) === String(target))) {
      relationships.push(target);
    }
  }
  return { ...semantics, relationships };
}

export function withDisabled(
  semantics: UISemanticsPatch | undefined,
  disabled: boolean,
): UISemanticsPatch | undefined {
  return { ...semantics, state: { ...semantics?.state, disabled } };
}

export function withSelection(
  semantics: UISemanticsPatch | undefined,
  selected: boolean,
  disabled: boolean,
): UISemanticsPatch {
  return { ...semantics, state: { ...semantics?.state, disabled, selected } };
}

export function withExpanded(
  semantics: UISemanticsPatch | undefined,
  expanded: boolean,
): UISemanticsPatch {
  return { ...semantics, state: { ...semantics?.state, expanded } };
}

export function withTabState(
  semantics: UISemanticsPatch | undefined,
  selected: boolean,
  disabled: boolean,
): UISemanticsPatch {
  return { ...semantics, state: { ...semantics?.state, disabled, selected } };
}

export function withValue(
  semantics: UISemanticsPatch | undefined,
  value: string | undefined,
): UISemanticsPatch | undefined {
  return value === undefined ? semantics : { ...semantics, value: semantics?.value ?? value };
}
