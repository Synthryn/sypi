import type { SceneNode, SceneSnapshot } from "@sytui/spec";

import type { LayoutResult } from "./layout.ts";
import {
  admitCustomSurfaceSnapshot,
  bindCustomSurfaceSnapshotDimensions,
  type CustomSurfaceSnapshot,
  type CustomSurfaceSnapshotMap,
} from "./custom-surface.ts";
import type { RenderOptionsSnapshot, SceneRenderOptions } from "./render-pipeline.ts";
import {
  normalizeDirtyBaseRevision,
  normalizeDirtyNodeIds,
} from "./render-pipeline-delta-utils.ts";

export function snapshotRenderOptions(
  options: SceneRenderOptions,
  scene: SceneSnapshot,
): RenderOptionsSnapshot {
  const viewport = options.viewport;
  const cursor = options.cursor;
  return Object.freeze({
    cursor:
      cursor === undefined
        ? undefined
        : cursor === null
          ? null
          : Object.freeze({
              column: cursor.column,
              row: cursor.row,
              shape: cursor.shape,
              visible: cursor.visible,
            }),
    focusedNodeId: options.focusedNodeId ?? null,
    frameId: options.frameId,
    profile: options.profile,
    sceneRevision: options.sceneRevision,
    dirtyNodeIds: snapshotDirtyNodeIds(options.dirtyNodeIds),
    dirtyBaseRevision: snapshotDirtyBaseRevision(options.dirtyBaseRevision),
    styleEnvironment:
      options.styleEnvironment === undefined
        ? Object.freeze({})
        : Object.freeze({
            ascii: options.styleEnvironment.ascii,
            colorDepth: options.styleEnvironment.colorDepth,
            colorScheme: options.styleEnvironment.colorScheme,
            mouse: options.styleEnvironment.mouse,
            noColor: options.styleEnvironment.noColor,
            reducedMotion: options.styleEnvironment.reducedMotion,
          }),
    theme: options.theme,
    themeProfileHash: options.themeProfileHash,
    inputSelection:
      options.inputSelection === undefined
        ? undefined
        : options.inputSelection === null
          ? null
          : Object.freeze({
              cursor: options.inputSelection.cursor,
              selectionEnd: options.inputSelection.selectionEnd,
              selectionStart: options.inputSelection.selectionStart,
              viewport:
                options.inputSelection.viewport === undefined
                  ? undefined
                  : Object.freeze({
                      leftColumn: options.inputSelection.viewport.leftColumn,
                      topLine: options.inputSelection.viewport.topLine,
                    }),
            }),
    customSurfaces: snapshotCustomSurfaces(options.customSurfaces, scene),
    viewport: Object.freeze({ columns: viewport.columns, rows: viewport.rows }),
  });
}

function snapshotDirtyNodeIds(
  value: SceneRenderOptions["dirtyNodeIds"],
): readonly string[] | undefined {
  const normalized = normalizeDirtyNodeIds(value);
  return normalized === null ? undefined : normalized;
}

function snapshotDirtyBaseRevision(
  value: SceneRenderOptions["dirtyBaseRevision"],
): string | null | undefined {
  return normalizeDirtyBaseRevision(value);
}

export function bindCustomSurfaceDimensions(
  input: ReadonlyMap<string, CustomSurfaceSnapshot> | undefined,
  layout: LayoutResult,
): ReadonlyMap<string, CustomSurfaceSnapshot> | undefined {
  if (input === undefined) return undefined;
  const placements = new Map<string, LayoutResult["placements"][number]>(
    layout.placements.map((placement) => [placement.id, placement] as const),
  );
  const bound = new Map<string, CustomSurfaceSnapshot>();
  for (const [nodeId, snapshot] of input) {
    const placement = placements.get(nodeId);
    bound.set(
      nodeId,
      placement === undefined
        ? snapshot
        : bindCustomSurfaceSnapshotDimensions(
            snapshot,
            placement.rect.width,
            placement.rect.height,
          ),
    );
  }
  return bound;
}

function snapshotCustomSurfaces(
  input: CustomSurfaceSnapshotMap | undefined,
  scene: SceneSnapshot,
): ReadonlyMap<string, CustomSurfaceSnapshot> | undefined {
  if (input === undefined) return undefined;
  const nodes = new Map<string, SceneNode>(scene.nodes.map((node) => [node.id, node] as const));
  const entries = isSnapshotMap(input)
    ? [...input.entries()]
    : Object.keys(snapshotRecord(input)).map(
        (nodeId) => [nodeId, snapshotRecord(input)[nodeId]] as const,
      );
  const snapshots = new Map<string, CustomSurfaceSnapshot>();
  for (const [nodeId, snapshot] of entries) {
    const node = nodes.get(nodeId);
    if (node === undefined || node.props.kind !== "custom-surface") {
      throw new Error(`custom surface snapshot key ${nodeId} is not a custom-surface scene node`);
    }
    snapshots.set(
      nodeId,
      admitCustomSurfaceSnapshot(snapshot, {
        alt: node.props.alt,
        protocol: node.props.protocol,
      }),
    );
  }
  return snapshots;
}

function snapshotRecord(
  input: CustomSurfaceSnapshotMap,
): Readonly<Record<string, CustomSurfaceSnapshot>> {
  if (!isSnapshotRecord(input)) {
    throw new Error("custom surface snapshots must be a map or record");
  }
  return input;
}

function isSnapshotMap(
  input: CustomSurfaceSnapshotMap,
): input is ReadonlyMap<string, CustomSurfaceSnapshot> {
  return input instanceof Map;
}

function isSnapshotRecord(
  input: CustomSurfaceSnapshotMap,
): input is Readonly<Record<string, CustomSurfaceSnapshot>> {
  return !(input instanceof Map);
}
