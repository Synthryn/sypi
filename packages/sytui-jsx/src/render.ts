import {
  frameFromUnicode,
  getUnicodeProfile,
  renderUnicode,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  type CellFrame,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import type { UIElement } from "./index.ts";
import { projectElement, type SceneProjectionOptions } from "./scene.ts";

const DEFAULT_THEME_HASH = sha256Text("sytui.theme.adaptive-terminal-default");

export interface SceneRenderOptions extends SceneProjectionOptions {
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
}

export interface RenderedElement {
  readonly scene: SceneSnapshot;
  readonly cellFrame: CellFrame;
}

/** Projects JSX and immediately runs the public core Unicode/CellFrame renderer. */
export function renderElement(
  element: UIElement,
  options: SceneRenderOptions,
): ContractResult<RenderedElement> {
  const projected = projectElement(element, options);
  if (!projected.ok) return projected;
  const frame = renderScene(projected.value, options);
  if (!frame.ok) return frame;
  return contractSuccess(Object.freeze({ scene: projected.value, cellFrame: frame.value }));
}

/** Renders an already admitted SceneSnapshot through the public core renderer. */
export function renderScene(
  scene: SceneSnapshot,
  options: Pick<SceneRenderOptions, "unicodeProfile" | "themeProfileHash"> = {},
): ContractResult<CellFrame> {
  try {
    const surface = scene.surfaces[0];
    if (surface === undefined) return renderFailure("a scene with a primary surface", "missing");
    const profile = getUnicodeProfile(options.unicodeProfile);
    const spans: {
      readonly id: string;
      readonly row: number;
      readonly startColumn: number;
      readonly width: number;
      readonly text: string;
      readonly semanticOwner: string;
      readonly hitOwner: string | null;
      readonly sourceStart: number;
      readonly sourceEnd: number;
      readonly styleId: string;
    }[] = [];
    const styles: {
      readonly id: string;
      readonly foreground: string;
      readonly background: string;
      readonly attributes: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
    }[] = [];
    const styleIds = new Map<string, string>();
    let rowOffset = 0;
    for (const node of orderedNodes(scene)) {
      const text = textForNode(node);
      if (text === "" || rowOffset >= surface.rows) continue;
      const styleId = styleForNode(node, styles, styleIds);
      const rendered = renderUnicode({
        text,
        profile: profile.id,
        columns: surface.columns,
        rows: surface.rows - rowOffset,
        semanticOwner: node.id,
        hitOwner: node.style.interaction.pointerEvents === "none" ? null : node.id,
      });
      if (!rendered.ok) return rendered;
      for (const span of rendered.value.spans) {
        spans.push(
          Object.freeze({
            id: `span:${spans.length}`,
            row: span.row + rowOffset,
            startColumn: span.startColumn,
            width: span.width,
            text: span.text,
            semanticOwner: span.semanticOwner,
            hitOwner: span.hitOwner,
            sourceStart: span.sourceStart,
            sourceEnd: span.sourceEnd,
            styleId,
          }),
        );
      }
      rowOffset = Math.min(surface.rows, rowOffset + rendered.value.usedRows);
    }
    return frameFromUnicode({
      frameId: scene.revision,
      sceneRevision: scene.revision,
      columns: surface.columns,
      rows: surface.rows,
      unicodeProfileHash: profile.hash,
      themeProfileHash: options.themeProfileHash ?? DEFAULT_THEME_HASH,
      cursor: null,
      styles,
      spans,
    });
  } catch (cause: unknown) {
    return renderFailure("a valid SceneSnapshot and bounded viewport", describeCause(cause));
  }
}

function orderedNodes(scene: SceneSnapshot): readonly SceneNode[] {
  const byId = new Map(scene.nodes.map((node) => [node.id, node] as const));
  const visited = new Set<string>();
  const ordered: SceneNode[] = [];
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    const node = byId.get(id);
    if (node === undefined) return;
    visited.add(id);
    ordered.push(node);
    for (const child of node.children) visit(child);
  };
  for (const root of scene.roots) visit(root.nodeId);
  for (const node of scene.nodes) visit(node.id);
  return ordered;
}

function textForNode(node: SceneNode): string {
  switch (node.props.kind) {
    case "text":
      return node.props.text;
    case "input":
      return node.props.value === "" ? node.props.placeholder : node.props.value;
    case "custom-surface":
      return node.props.alt;
    case "view":
      return node.props.label ?? "";
    case "overlay":
    case "portal":
    case "scroll-area":
      return "";
  }
}

function styleForNode(
  node: SceneNode,
  styles: {
    readonly id: string;
    readonly foreground: string;
    readonly background: string;
    readonly attributes: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
  }[],
  styleIds: Map<string, string>,
): string {
  const style = node.style.paint;
  const key = JSON.stringify(style);
  const existing = styleIds.get(key);
  if (existing !== undefined) return existing;
  const id = `node-style-${styles.length}`;
  styleIds.set(key, id);
  styles.push(
    Object.freeze({
      id,
      foreground: style.foreground,
      background: style.background,
      attributes: Object.freeze([...style.emphasis]),
    }),
  );
  return id;
}

function renderFailure(expected: string, received: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [expected],
    received: [received],
    remedy: "repair the scene or viewport before rendering again",
    context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
  });
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `<${cause.name}>` : `<${typeof cause}>`;
}
