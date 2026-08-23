import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractResult,
  type SceneNode,
} from "@sytui/spec";

import { resolveThemeGlyphText, type ResolvedStyleEnvironment } from "./style-theme.ts";
import type { ResolvedTheme } from "./style.ts";
import { inputLineBreakLength } from "./input-line-break.ts";

export const SYNTHETIC_ROOT_ID = "sytui-surface-root";

/**
 * Preserve the semantic text for a custom surface when its visual extension
 * is unavailable.  Scene admission already requires a non-empty `alt`, but
 * keeping the defensive fallback here makes app-local surfaces safe to
 * project before they cross that boundary.
 */
export function customSurfaceFallbackText(protocol: string, alt: string): string {
  return alt.length > 0 ? alt : `${protocol} unavailable`;
}

export function textForNode(node: SceneNode): string {
  switch (node.props.kind) {
    case "custom-surface":
      return customSurfaceFallbackText(node.props.protocol, node.props.alt);
    case "input":
      return node.props.value === "" ? node.props.placeholder : node.props.value;
    case "text":
      return node.props.text;
    case "view":
      return "";
    case "overlay":
    case "portal":
    case "scroll-area":
      return "";
  }
}

/**
 * Return the text that participates in cell measurement and paint. Semantic
 * projections keep using `textForNode`; only authored text marked with a
 * theme glyph is replaced for the visual pipeline.
 */
export function displayTextForNode(
  node: SceneNode,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
): string {
  if (node.props.kind !== "text") return textForNode(node);
  return resolveThemeGlyphText(node.props.text, environment.ascii, node.props.glyph, theme.glyphs);
}

/** Single-line inputs consume pasted line breaks as visible spaces. */
export function inputDisplayText(node: SceneNode): string {
  if (node.props.kind !== "input") return textForNode(node);
  const value = node.props.value === "" ? node.props.placeholder : node.props.value;
  if (node.props.multiline) return value;
  let result = "";
  let segmentStart = 0;
  for (let index = 0; index < value.length; index += 1) {
    const breakLength = inputLineBreakLength(value, index);
    if (breakLength === 0) continue;
    result += `${value.slice(segmentStart, index)} `;
    index += breakLength - 1;
    segmentStart = index + 1;
  }
  return segmentStart === 0 ? value : result + value.slice(segmentStart);
}

export function renderFailure(cause: unknown): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a complete scene that can be laid out and composed into a CellFrame"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the scene layout, text, and viewport values and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
