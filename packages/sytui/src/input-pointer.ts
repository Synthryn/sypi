import { inputLineRanges, segmentUnicode } from "@sytui/core";

import { SytuiAppError } from "./errors.ts";
import type { SytuiInputBinding, SytuiTextInputController } from "./input-binding.ts";
import type {
  SytuiActionPointerMetadata,
  SytuiInputMouseEvent,
  SytuiPointerMetadata,
} from "./public-types.ts";
import { actionPointerWheelFields, pointerAxis, pointerSign } from "./pointer-metadata.ts";

export interface SytuiInputHitRegion {
  readonly targetId: bigint;
  readonly ownerId: bigint;
  readonly rect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly clipRect?: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }> | null;
  readonly pointerEvents: "auto" | "none";
  readonly visible: boolean;
  readonly disabled?: boolean;
}

export interface SytuiInputPointerArtifacts {
  readonly accessibility: Readonly<{
    readonly nodes: readonly Readonly<{ readonly id: string; readonly role: string }>[];
  }>;
  readonly hitRegions?: readonly SytuiInputHitRegion[];
}

/** Internal spelling retained for the text-input bridge's command adapter. */
export type SytuiInputPointerMetadata = SytuiPointerMetadata;

export function actionPointerForInvocation(
  pointer: SytuiPointerMetadata | undefined,
): SytuiActionPointerMetadata | undefined {
  if (pointer === undefined) return undefined;
  const wheel = pointer.phase === "wheel" ? wheelMetadata(pointer) : undefined;
  const wheelFields = actionPointerWheelFields(pointer);
  return Object.freeze({
    dx: pointer.deltaColumn,
    dy: pointer.deltaRow,
    modifiers: Object.freeze([...pointer.modifiers]),
    phase: pointer.phase,
    x: pointer.column,
    y: pointer.row,
    ...(pointer.pointerId === undefined ? {} : { pointerId: pointer.pointerId }),
    ...(pointer.device === undefined ? {} : { device: pointer.device }),
    ...(pointer.isPrimary === undefined ? {} : { isPrimary: pointer.isPrimary }),
    ...(pointer.contactCount === undefined ? {} : { contactCount: pointer.contactCount }),
    ...(pointer.contactPolicy === undefined ? {} : { contactPolicy: pointer.contactPolicy }),
    ...wheelFields,
    ...(wheel === undefined ? {} : { wheel }),
  });
}

function wheelMetadata(pointer: SytuiPointerMetadata): SytuiActionPointerMetadata["wheel"] {
  const deltaColumn = pointer.deltaColumn;
  const deltaRow = pointer.deltaRow;
  const delta = deltaColumn !== 0 ? deltaColumn : deltaRow;
  if (delta === 0) return undefined;
  const direction =
    deltaColumn !== 0 ? (deltaColumn < 0 ? "left" : "right") : deltaRow < 0 ? "up" : "down";
  return Object.freeze({
    axis: pointerAxis(deltaColumn, deltaRow),
    delta,
    deltaColumn,
    deltaRow,
    direction,
  });
}

export interface PointerSelectionState {
  anchor: number;
  dragging: boolean;
  moved: boolean;
  lastClick:
    | Readonly<{
        readonly column: number;
        readonly row: number;
        readonly nodeId: bigint;
      }>
    | undefined;
}

type InputMouseEventWithClickCount = SytuiInputMouseEvent &
  Readonly<{ readonly clickCount?: number }>;

export function pointerEventForInvocation(
  pointer: SytuiInputPointerMetadata | undefined,
  button: "auxiliary" | "primary" | "secondary" | null | undefined,
): SytuiInputMouseEvent | undefined {
  if (pointer === undefined) return undefined;
  const action = pointer.phase;
  if (action !== "press" && action !== "release" && action !== "move" && action !== "wheel") {
    return undefined;
  }
  return Object.freeze({
    action,
    button:
      button === "auxiliary" ? "middle" : button === null || button === undefined ? "none" : button,
    column: pointer.column,
    delta: pointer.deltaRow < 0 ? -1 : pointer.deltaRow > 0 ? 1 : 0,
    modifiers: Object.freeze(
      pointer.modifiers.map((modifier) => (modifier === "control" ? "ctrl" : modifier)),
    ),
    row: pointer.row,
    routeGeneration: "pointer",
    type: "mouse",
    ...(pointer.pointerId === undefined ? {} : { pointerId: pointer.pointerId }),
    ...(pointer.device === undefined ? {} : { device: pointer.device }),
    ...(pointer.isPrimary === undefined ? {} : { isPrimary: pointer.isPrimary }),
    ...(pointer.contactCount === undefined ? {} : { contactCount: pointer.contactCount }),
    ...(pointer.contactPolicy === undefined ? {} : { contactPolicy: pointer.contactPolicy }),
    ...(pointer.phase === "wheel"
      ? {
          axis: pointerAxis(pointer.deltaColumn, pointer.deltaRow),
          deltaColumn: pointerSign(pointer.deltaColumn),
          deltaRow: pointerSign(pointer.deltaRow),
        }
      : {}),
  });
}

export function pointerBindingForEvent(
  bindings: readonly SytuiInputBinding[],
  artifacts: SytuiInputPointerArtifacts | null,
  event: SytuiInputMouseEvent,
  states: WeakMap<SytuiTextInputController, PointerSelectionState>,
): SytuiInputBinding | undefined {
  if (event.action === "cancel" || event.action === "move" || event.action === "release") {
    for (const binding of bindings) {
      const state = states.get(binding.controller);
      if (state?.dragging) return binding;
    }
  }
  if (event.action === "wheel") return undefined;
  return bindings.find((binding) => pointerHit(binding.nodeId, artifacts, event));
}

export function handleInputPointer(
  binding: SytuiInputBinding,
  event: SytuiInputMouseEvent,
  artifacts: SytuiInputPointerArtifacts | null,
  states: WeakMap<SytuiTextInputController, PointerSelectionState>,
): boolean {
  if (event.action !== "cancel" && event.button !== "primary") return false;
  if (event.action === "press") return handlePointerPress(binding, event, artifacts, states);
  const state = states.get(binding.controller);
  if (state === undefined || !state.dragging) {
    return handlePointerWithoutDrag(binding, event, artifacts, states, state);
  }
  return handleActivePointer(binding, event, artifacts, state);
}

function handlePointerPress(
  binding: SytuiInputBinding,
  event: SytuiInputMouseEvent,
  artifacts: SytuiInputPointerArtifacts | null,
  states: WeakMap<SytuiTextInputController, PointerSelectionState>,
  offsetOverride?: number,
): boolean {
  const offset = offsetOverride ?? pointerOffset(binding, event, artifacts);
  if (offset === undefined) return false;
  if (!binding.controller.snapshot.focused) {
    const focused = binding.controller.dispatch({ kind: "command", commandId: "input.focus" });
    if (!focused.ok) {
      const received = `${focused.error.code}: ${focused.error.received.join(", ")}`;
      throw new SytuiAppError({
        code: "SYTUI_APP_INPUT_FAILURE",
        message: "a focusable text input controller",
        remedy: focused.error.remedy,
        cause: received,
      });
    }
  }
  const previous = states.get(binding.controller);
  const state: PointerSelectionState = previous ?? {
    anchor: binding.controller.snapshot.cursor ?? 0,
    dragging: false,
    moved: false,
    lastClick: undefined,
  };
  const clickCount = clickCountFor(event);
  const isDoubleClick =
    (clickCount !== undefined && clickCount >= 2) ||
    (clickCount === undefined &&
      state.lastClick?.nodeId === binding.nodeId &&
      state.lastClick.column === event.column &&
      state.lastClick.row === event.row);
  if (isDoubleClick && !event.modifiers.includes("shift")) {
    const value = binding.controller.snapshot.value;
    const word = value === undefined ? undefined : wordSelection(value, offset);
    if (word !== undefined) {
      dispatchInputSelection(binding.controller, word.start, word.end);
      state.anchor = word.start;
    } else {
      dispatchInputSelection(binding.controller, offset, offset);
      state.anchor = offset;
    }
  } else {
    const anchor = event.modifiers.includes("shift") ? state.anchor : offset;
    dispatchInputSelection(binding.controller, anchor, offset);
    state.anchor = anchor;
  }
  state.dragging = true;
  state.moved = false;
  state.lastClick = undefined;
  states.set(binding.controller, state);
  return true;
}

function handlePointerWithoutDrag(
  binding: SytuiInputBinding,
  event: SytuiInputMouseEvent,
  artifacts: SytuiInputPointerArtifacts | null,
  states: WeakMap<SytuiTextInputController, PointerSelectionState>,
  state: PointerSelectionState | undefined,
): boolean {
  if (event.action !== "release" && event.action !== "move") return false;
  if (event.action === "move" && state !== undefined) state.lastClick = undefined;
  const offset = pointerOffset(binding, event, artifacts, true);
  if (offset === undefined || !handlePointerPress(binding, event, artifacts, states, offset)) {
    return false;
  }
  return handleInputPointer(binding, event, artifacts, states);
}

function handleActivePointer(
  binding: SytuiInputBinding,
  event: SytuiInputMouseEvent,
  artifacts: SytuiInputPointerArtifacts | null,
  state: PointerSelectionState,
): boolean {
  if (event.action === "move") {
    const offset = pointerOffset(binding, event, artifacts, true);
    if (offset === undefined) return true;
    if (offset !== binding.controller.snapshot.cursor) {
      dispatchInputSelection(binding.controller, state.anchor, offset);
      state.moved = true;
    }
    return true;
  }
  if (event.action === "cancel") {
    state.dragging = false;
    state.moved = false;
    state.lastClick = undefined;
    return true;
  }
  if (event.action !== "release") return false;
  const offset = pointerOffset(binding, event, artifacts, true);
  if (offset !== undefined && state.moved) {
    dispatchInputSelection(binding.controller, state.anchor, offset);
  }
  state.dragging = false;
  state.lastClick = state.moved
    ? undefined
    : Object.freeze({
        column: event.column,
        row: event.row,
        nodeId: binding.nodeId,
      });
  return true;
}

function clickCountFor(event: SytuiInputMouseEvent): number | undefined {
  const candidate = (event as InputMouseEventWithClickCount).clickCount;
  return candidate !== undefined && Number.isSafeInteger(candidate) && candidate > 0
    ? candidate
    : undefined;
}

function pointerHit(
  nodeId: bigint,
  artifacts: SytuiInputPointerArtifacts | null,
  event: SytuiInputMouseEvent,
): boolean {
  if (artifacts === null || event.action === "wheel") return false;
  if (!isTextInputTarget(artifacts, nodeId.toString(10))) return false;
  return (
    artifacts.hitRegions?.some(
      (region) =>
        (region.ownerId === nodeId || region.targetId === nodeId) &&
        hitRegionContains(region, event.column, event.row),
    ) ?? false
  );
}

function hitRegionContains(region: SytuiInputHitRegion, column: number, row: number): boolean {
  if (!region.visible || region.pointerEvents === "none" || region.disabled === true) return false;
  if (!containsPoint(region.rect, column, row)) return false;
  return region.clipRect === undefined || region.clipRect === null
    ? true
    : containsPoint(region.clipRect, column, row);
}

function containsPoint(
  rect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>,
  column: number,
  row: number,
): boolean {
  return (
    column >= rect.column &&
    row >= rect.row &&
    column < rect.column + rect.width &&
    row < rect.row + rect.height
  );
}

function pointerOffset(
  binding: SytuiInputBinding,
  event: SytuiInputMouseEvent,
  artifacts: SytuiInputPointerArtifacts | null,
  allowOutside = false,
): number | undefined {
  if (artifacts === null) return undefined;
  const candidates = artifacts.hitRegions?.filter(
    (candidate) =>
      (candidate.ownerId === binding.nodeId || candidate.targetId === binding.nodeId) &&
      candidate.visible &&
      candidate.pointerEvents !== "none" &&
      candidate.disabled !== true,
  );
  const region =
    candidates?.find((candidate) => hitRegionContains(candidate, event.column, event.row)) ??
    (allowOutside ? candidates?.[0] : undefined);
  if (region === undefined) return undefined;
  const value = binding.controller.snapshot.value;
  if (typeof value !== "string") return undefined;
  const viewport = binding.controller.snapshot.viewport;
  const bounds = pointerBounds(region);
  const relativeRow = clamp(event.row - bounds.row, 0, Math.max(0, bounds.height - 1));
  const relativeColumn = clamp(event.column - bounds.column, 0, Math.max(0, bounds.width - 1));
  const lines = inputLineRanges(value);
  const topLine = binding.multiline === true ? (viewport?.topLine ?? 0) : 0;
  const lineIndex = Math.min(lines.length - 1, topLine + relativeRow);
  const line = lines[Math.max(0, lineIndex)];
  if (line === undefined) return value.length;
  const leftColumn = viewport?.leftColumn ?? 0;
  const text = value.slice(line.start, line.end);
  const segmented = segmentUnicode({ text });
  if (!segmented.ok) return undefined;
  const clusters = segmented.value.clusters;
  const startIndex = Math.min(Math.max(0, leftColumn), clusters.length);
  const targetCell = relativeColumn;
  let cell = 0;
  for (let index = startIndex; index < clusters.length; index += 1) {
    const cluster = clusters[index];
    if (cluster === undefined) break;
    const width = Math.max(1, cluster.width);
    if (targetCell < cell + Math.ceil(width / 2)) {
      return line.start + cluster.sourceStart;
    }
    cell += width;
    if (targetCell < cell) return line.start + cluster.sourceEnd;
  }
  return line.start + text.length;
}

function pointerBounds(region: SytuiInputHitRegion): Readonly<{
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}> {
  const clip = region.clipRect;
  if (clip === undefined || clip === null) return region.rect;
  const column = Math.max(region.rect.column, clip.column);
  const row = Math.max(region.rect.row, clip.row);
  const right = Math.min(region.rect.column + region.rect.width, clip.column + clip.width);
  const bottom = Math.min(region.rect.row + region.rect.height, clip.row + clip.height);
  return {
    column,
    row,
    width: Math.max(0, right - column),
    height: Math.max(0, bottom - row),
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function wordSelection(
  value: string,
  offset: number,
): Readonly<{ readonly start: number; readonly end: number }> | undefined {
  if (value.length === 0) return undefined;
  const safeOffset = Math.min(Math.max(0, offset), value.length);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  for (const segment of segmenter.segment(value)) {
    const start = segment.index;
    const end = start + segment.segment.length;
    if (safeOffset < start || safeOffset > end) continue;
    if (segment.isWordLike === true) return Object.freeze({ start, end });
    if (safeOffset === end && end < value.length) continue;
    return Object.freeze({ start, end });
  }
  return undefined;
}

function dispatchInputSelection(
  controller: SytuiTextInputController,
  start: number,
  end: number,
): void {
  if (controller.setSelection === undefined) return;
  const result = controller.setSelection(start, end);
  if (result.ok) return;
  const received = `${result.error.code}: ${result.error.received.join(", ")}`;
  throw new SytuiAppError({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: "a grapheme-boundary text input selection",
    remedy: result.error.remedy,
    cause: received,
  });
}

function isTextInputTarget(artifacts: SytuiInputPointerArtifacts, nodeId: string): boolean {
  return artifacts.accessibility.nodes.find((node) => node.id === nodeId)?.role === "textbox";
}
