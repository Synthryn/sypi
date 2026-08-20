import {
  createAccessibilitySnapshot,
  frameFromUnicode,
  getUnicodeProfile,
  renderUnicode,
  type AccessibilitySourceNode,
} from "@sytui/core";
import {
  contractSuccess,
  sha256Text,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

const THEME_PROFILE_HASH = sha256Text("sytui.theme.adaptive-terminal-default");

export interface SceneArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
}

export interface ArtifactOptions {
  readonly focusedNodeId: bigint | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export function deriveSceneArtifacts(
  scene: SceneSnapshot,
  options: ArtifactOptions,
): ContractResult<SceneArtifacts> {
  const accessibilityResult = deriveAccessibility(scene, options.focusedNodeId);
  if (!accessibilityResult.ok) return accessibilityResult;
  const frameResult = deriveCellFrame(scene, options.viewport);
  if (!frameResult.ok) return frameResult;
  return contractSuccess(
    Object.freeze({
      accessibility: accessibilityResult.value,
      cellFrame: frameResult.value,
    }),
  );
}

function deriveAccessibility(
  scene: SceneSnapshot,
  focusedNodeId: bigint | null,
): ContractResult<AccessibilitySnapshot> {
  const parents = Object.fromEntries(
    scene.nodes.flatMap((node) => node.children.map((child) => [child, node.id] as const)),
  );
  const semanticIds = Object.fromEntries(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => [node.id, true] as const),
  );
  const parentCount = Object.keys(parents).length;
  const nodes: AccessibilitySourceNode[] = [];
  for (const node of scene.nodes) {
    if (node.semantics === null) continue;
    nodes.push({
      id: BigInt(node.id),
      parentId: semanticParentId(node.id, parents, semanticIds, parentCount),
      role: node.semantics.role,
      name: node.semantics.name,
      description: node.semantics.description,
      value: node.semantics.value,
      text: node.semantics.sensitive ? "" : textForNode(node),
      state: node.semantics.state,
      relationships: node.semantics.relationships.map((id) => BigInt(id)),
      actions: node.bindings.length === 0 ? [] : ["activate"],
      sensitive: node.semantics.sensitive,
      live: node.semantics.live,
    });
  }
  const focused =
    focusedNodeId !== null && semanticIds[String(focusedNodeId)] ? focusedNodeId : null;
  return createAccessibilitySnapshot({
    sessionGeneration: BigInt(scene.sessionGeneration),
    revision: BigInt(scene.revision),
    focusedNodeId: focused,
    nodes,
    fullResync: true,
  });
}

function semanticParentId(
  nodeId: string,
  parents: Readonly<Record<string, string | null>>,
  semanticIds: Readonly<Record<string, true>>,
  parentCount: number,
): bigint | null {
  let parentId = parents[nodeId] ?? null;
  for (let depth = 0; parentId !== null && depth <= parentCount; depth += 1) {
    if (semanticIds[parentId]) return BigInt(parentId);
    parentId = parents[parentId] ?? null;
  }
  return null;
}

function deriveCellFrame(
  scene: SceneSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): ContractResult<CellFrame> {
  const profile = getUnicodeProfile();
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
  }[] = [];
  let rowOffset = 0;
  for (const node of scene.nodes) {
    const text = textForNode(node);
    if (text === "" || rowOffset >= viewport.rows) continue;
    const rendered = renderUnicode({
      text,
      profile: profile.id,
      columns: viewport.columns,
      rows: viewport.rows - rowOffset,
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
        }),
      );
    }
    rowOffset = Math.min(viewport.rows, rowOffset + rendered.value.usedRows);
  }
  return frameFromUnicode({
    frameId: scene.revision,
    sceneRevision: scene.revision,
    columns: viewport.columns,
    rows: viewport.rows,
    unicodeProfileHash: profile.hash,
    themeProfileHash: THEME_PROFILE_HASH,
    cursor: null,
    spans,
  });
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
