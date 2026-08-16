import type {
  CancelClaim,
  PointerIntent,
  PointerPolicy as TuiPointerPolicy,
  RenderContext,
  TuiPointerInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { tuiComponent as createTuiComponent, type ManagedComponent } from "./component.ts";
import { type PointerCapture, type PointerHit, type SgrMouseEvent } from "./list-surface-event.ts";
import type { ListSurface } from "./list-surface.ts";

/** The SGR-1006 report prefix. Kept here so package input has no root import. */
const ESC = "\x1b";
const MOUSE_PREFIX = `${ESC}[<`;
const MOUSE_BODY = /^(\d+);(\d+);(\d+)([Mm])$/;
const MOUSE_REPORT = new RegExp(`${ESC}\\[<\\d+;\\d+;\\d+[Mm]`, "y");

/** Full-motion SGR tracking, enabled only while a full surface is mounted. */
export const LIST_SURFACE_MOUSE_ON = "\x1b[?1000h\x1b[?1003h\x1b[?1006h";
export const LIST_SURFACE_MOUSE_OFF = "\x1b[?1006l\x1b[?1003l\x1b[?1000l";
/** Click-only SGR tracking preserves native scroll and selection gestures. */
export const LIST_SURFACE_MOUSE_ON_CLICK = "\x1b[?1000h\x1b[?1006h";
export const LIST_SURFACE_MOUSE_OFF_CLICK = "\x1b[?1006l\x1b[?1000l";

export interface PositionedMouse extends SgrMouseEvent {
  readonly column: number;
  readonly row: number;
}

export interface ListSurfacePointerBounds {
  /** Zero-based screen column of the owned rectangle. */
  readonly column?: number;
  /** Zero-based screen row of the owned rectangle. */
  readonly row: number;
  readonly width?: number;
  readonly height: number;
}

export interface ListSurfaceRenderLayout {
  readonly width: number;
  readonly rows: number;
}

/** The minimal terminal write surface used for pointer tracking. */
export interface ListSurfaceTerminal {
  write(data: string): void;
}

export interface TerminalInputDecision {
  readonly consume?: boolean;
}

/** Raw terminal-input subscription supplied by the interactive host. */
export type ListSurfaceInputRegistrar = (
  handler: (data: string) => TerminalInputDecision | undefined,
) => () => void;

/** A mountable component carrying the list surface behind its render cache. */
export type ListSurfaceComponent = ManagedComponent & {
  readonly surface: ListSurface;
  readonly renderedLayout: () => ListSurfaceRenderLayout | undefined;
  readonly inputLayer: TuiInputLayer;
  readonly pointerPolicy: TuiPointerPolicy;
  readonly cancelClaim?: CancelClaim;
};

/** A mounted input bridge. `handle` returns whether it consumed the bytes. */
export interface ListSurfaceMount {
  readonly component: ListSurfaceComponent;
  handle(data: string): boolean;
  dispose(): void;
}

export interface ListSurfaceMountOptions {
  /** Terminal rows before the surface; removed from SGR's one-based row. */
  readonly rowOffset?: number | (() => number);
  /** The complete screen rectangle owned by a framed surface, when present. */
  readonly pointerBounds?: ListSurfacePointerBounds | (() => ListSurfacePointerBounds | undefined);
  /** Return false while another overlay owns the terminal pointer. */
  readonly isPointerOwner?: () => boolean;
  readonly requestRender?: () => void;
  readonly terminal?: ListSurfaceTerminal | undefined;
  readonly onTerminalInput?: ListSurfaceInputRegistrar | undefined;
  readonly onError?: (error: Error) => void;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** Decode raw terminal bytes to a normalized SGR-1006 mouse report, or undefined. */
export function parseMouse(data: string): PositionedMouse | undefined {
  if (!data.startsWith(MOUSE_PREFIX)) return undefined;
  const match = MOUSE_BODY.exec(data.slice(MOUSE_PREFIX.length));
  if (match === null) return undefined;
  const [, rawButton, rawColumn, rawRow, suffix] = match;
  if (rawButton === undefined || rawColumn === undefined || rawRow === undefined) return undefined;
  const button = Number(rawButton);
  const column = Number(rawColumn);
  const wireRow = Number(rawRow);
  if (
    !Number.isSafeInteger(button) ||
    !Number.isSafeInteger(column) ||
    !Number.isSafeInteger(wireRow) ||
    column <= 0 ||
    wireRow <= 0
  ) {
    return undefined;
  }
  const release = suffix === "m";
  const wheelReport = (button & 64) !== 0;
  const wheelDirection = button & 3;
  const wheel = wheelReport && wheelDirection < 2 ? (wheelDirection === 0 ? -1 : 1) : null;
  const motion = (button & 32) !== 0 && !wheelReport;
  return {
    column: column - 1,
    row: wireRow - 1,
    release,
    wheel,
    motion,
    leftClick:
      !release &&
      wheel === null &&
      !motion &&
      (button & 3) === 0 &&
      // Shift-click belongs to terminal text selection, not an application surface.
      (button & 4) === 0,
  };
}

/** Decode a complete batch of adjacent SGR reports, or undefined for key input. */
function parseMouseBatch(data: string): readonly PositionedMouse[] | undefined {
  if (!data.startsWith(MOUSE_PREFIX)) return undefined;
  const reports: PositionedMouse[] = [];
  let start = 0;
  while (start < data.length) {
    MOUSE_REPORT.lastIndex = start;
    const match = MOUSE_REPORT.exec(data);
    if (match === null || match.index !== start) return [];
    const report = parseMouse(match[0]);
    if (report === undefined) return [];
    reports.push(report);
    start = MOUSE_REPORT.lastIndex;
  }
  return reports;
}

interface TrackingLeaseState {
  full: number;
  click: number;
  active: "full" | "click" | undefined;
}

const trackingLeases = new WeakMap<ListSurfaceTerminal, TrackingLeaseState>();

function desiredTracking(state: TrackingLeaseState): "full" | "click" | undefined {
  if (state.full > 0) return "full";
  if (state.click > 0) return "click";
  return undefined;
}

function syncTracking(terminal: ListSurfaceTerminal, state: TrackingLeaseState): void {
  const next = desiredTracking(state);
  if (next === state.active) return;
  if (state.active === "full") terminal.write(LIST_SURFACE_MOUSE_OFF);
  else if (state.active === "click") terminal.write(LIST_SURFACE_MOUSE_OFF_CLICK);
  if (next === "full") terminal.write(LIST_SURFACE_MOUSE_ON);
  else if (next === "click") terminal.write(LIST_SURFACE_MOUSE_ON_CLICK);
  state.active = next;
}

function acquireTracking(
  terminal: ListSurfaceTerminal | undefined,
  pointer: ListSurface["layer"]["pointer"],
): () => void {
  const kind = pointer === "full" || pointer === "click" ? pointer : undefined;
  if (terminal === undefined || kind === undefined) return () => {};

  let state = trackingLeases.get(terminal);
  if (state === undefined) {
    state = { full: 0, click: 0, active: undefined };
    trackingLeases.set(terminal, state);
  }
  state[kind] += 1;
  try {
    syncTracking(terminal, state);
  } catch (error) {
    state[kind] -= 1;
    if (state.full === 0 && state.click === 0 && state.active === undefined) {
      trackingLeases.delete(terminal);
    }
    throw error;
  }

  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    state[kind] = Math.max(0, state[kind] - 1);
    syncTracking(terminal, state);
    if (state.full === 0 && state.click === 0 && state.active === undefined) {
      trackingLeases.delete(terminal);
    }
  };
}

/** Render a surface with the standard width-safe component cache. */
export function surfaceComponent(
  surface: ListSurface,
  onDispose?: () => void,
): ListSurfaceComponent {
  let renderedLayout: ListSurfaceRenderLayout | undefined;
  const component = createTuiComponent({
    render: (width, context?: RenderContext): string[] => {
      const lines = surface.render(width);
      renderedLayout = { width, rows: lines.length };
      publishSurfaceRegions(surface, width, lines.length, context);
      return lines;
    },
    stateKey: () => surface.stateHash(),
    ...(onDispose === undefined ? {} : { dispose: onDispose }),
  }) as ListSurfaceComponent;
  const pointerPolicy: TuiPointerPolicy =
    surface.layer.pointer === "full"
      ? "full"
      : surface.layer.pointer === "click"
        ? "click-only"
        : "none";
  const inputLayer: TuiInputLayer = {
    pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") applySurfaceKey(surface, event.data);
      else applySurfaceInputPointer(surface, event);
    },
  };
  Object.defineProperties(component, {
    inputLayer: { configurable: true, enumerable: true, value: inputLayer },
    pointerPolicy: { configurable: true, enumerable: true, value: pointerPolicy },
  });
  component.handleInput = (data: string): void => applySurfaceKey(surface, data);
  if (surface.canCancel) {
    Object.defineProperty(component, "cancelClaim", {
      configurable: true,
      enumerable: true,
      value: {
        rung: "focused-layer",
        isActive: (): boolean => surface.canCancel,
        settle: (): void => {
          surface.cancel();
        },
      },
    });
  }
  Object.defineProperty(component, "surface", { value: surface });
  Object.defineProperty(component, "renderedLayout", {
    value: (): ListSurfaceRenderLayout | undefined => renderedLayout,
  });
  return component;
}

function applySurfaceKey(surface: ListSurface, data: string): void {
  const intent = surface.table.key(data);
  if (intent.kind !== "text") surface.apply(intent);
}

function applySurfaceInputPointer(surface: ListSurface, event: TuiPointerInputEvent): void {
  if (event.action === "wheel") {
    applySurfacePointer(surface, event.row, {
      kind: "scroll",
      column: event.column,
      row: event.row,
      delta: event.delta,
    });
    return;
  }
  if (event.action === "move") {
    applySurfacePointer(surface, event.row, {
      kind: "hover",
      column: event.column,
      row: event.row,
    });
    return;
  }
  if (event.action === "press" && event.button === 0) {
    applySurfacePointer(surface, event.row, {
      kind: "activate",
      column: event.column,
      row: event.row,
    });
  } else if (event.action === "press" && event.button === 2) {
    applySurfacePointer(surface, event.row, {
      kind: "dismiss",
      column: event.column,
      row: event.row,
    });
  }
}

function applySurfacePointer(
  surface: ListSurface,
  row: number,
  intent: Extract<PointerIntent, { readonly kind: "activate" | "hover" | "scroll" | "dismiss" }>,
): void {
  if (intent.copyMode) return;
  if (intent.kind === "dismiss") {
    surface.cancel();
    return;
  }
  const hit = surface.hitTest(row);
  const event =
    intent.kind === "hover"
      ? { release: false, wheel: null, motion: true, leftClick: false }
      : intent.kind === "scroll"
        ? { release: false, wheel: intent.delta, motion: false, leftClick: false }
        : { release: false, wheel: null, motion: false, leftClick: true };
  const decoded = surface.table.pointer(event, hit);
  if (decoded !== undefined) surface.apply(decoded);
}

function publishSurfaceRegions(
  surface: ListSurface,
  width: number,
  lineCount: number,
  context: RenderContext | undefined,
): void {
  if (context === undefined) return;
  for (let row = 0; row < lineCount; row += 1) {
    if (surface.hitTest(row).zone === "outside") continue;
    context.publish({
      id: `${surface.layer.id}-row-${row}`,
      captureKey: `${surface.layer.id}-row-${row}-${surface.hitTest(row).index ?? "chrome"}`,
      column: 0,
      row,
      width: Math.max(1, width),
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent): void => {
        if (
          intent.kind === "activate" ||
          intent.kind === "dismiss" ||
          intent.kind === "hover" ||
          intent.kind === "scroll"
        ) {
          applySurfacePointer(surface, row, intent);
        }
      },
    });
  }
}

function readNumber(value: number | (() => number) | undefined, fallback: number): number {
  const resolved = typeof value === "function" ? value() : value;
  return resolved === undefined || !Number.isFinite(resolved)
    ? fallback
    : Math.max(0, Math.floor(resolved));
}

function readBounds(
  value: ListSurfaceMountOptions["pointerBounds"],
): ListSurfacePointerBounds | undefined {
  const bounds = typeof value === "function" ? value() : value;
  if (bounds === undefined) return undefined;
  const row = Math.floor(bounds.row);
  const column = bounds.column === undefined ? undefined : Math.floor(bounds.column);
  const width = bounds.width === undefined ? undefined : Math.floor(bounds.width);
  const height = Math.floor(bounds.height);
  if (
    !Number.isSafeInteger(row) ||
    row < 0 ||
    (column !== undefined && (!Number.isSafeInteger(column) || column < 0)) ||
    (width !== undefined && (!Number.isSafeInteger(width) || width <= 0)) ||
    !Number.isSafeInteger(height) ||
    height <= 0
  ) {
    return undefined;
  }
  return {
    ...(column === undefined ? {} : { column }),
    row,
    ...(width === undefined ? {} : { width }),
    height,
  };
}

function containsBounds(
  bounds: ListSurfacePointerBounds | undefined,
  column: number,
  row: number,
): boolean {
  if (bounds === undefined || row < bounds.row || row >= bounds.row + bounds.height) return false;
  if (bounds.column === undefined || bounds.width === undefined) return true;
  return column >= bounds.column && column < bounds.column + bounds.width;
}

function sameHit(left: PointerHit | undefined, right: PointerHit): boolean {
  return left?.index === right.index && left?.zone === right.zone;
}

/**
 * Attach one package-owned list surface to an interactive host without
 * importing root shell code. Keyboard and pointer bytes decode through the
 * same binding table; the caller retains all global escape and editor policy.
 */
export function mountSurface(
  surface: ListSurface,
  options: ListSurfaceMountOptions = {},
): ListSurfaceMount {
  const component = surfaceComponent(surface);
  const mode = surface.layer.pointer === "none" ? undefined : surface.layer.pointer;
  const releaseTracking = acquireTracking(options.terminal, surface.layer.pointer);
  let disposed = false;
  let capture: PointerCapture | undefined;
  let capturePosition: { readonly column: number; readonly row: number } | undefined;
  let hovered: PointerHit | undefined;

  const hitAt = (
    mouse: PositionedMouse,
  ): { readonly hit: PointerHit; readonly owned: boolean; readonly capturesOutside: boolean } => {
    const offset = readNumber(options.rowOffset, 0);
    const localRow = mouse.row - offset;
    const layout = component.renderedLayout();
    if (layout !== undefined) component.render(layout.width);
    const refreshed = component.renderedLayout();
    const bounds = readBounds(options.pointerBounds);
    const inBounds = containsBounds(bounds, mouse.column, mouse.row);
    const capturesOutside = bounds !== undefined;
    const inRenderedLayout =
      refreshed !== undefined &&
      localRow >= 0 &&
      localRow < refreshed.rows &&
      mouse.column >= 0 &&
      mouse.column < refreshed.width;
    const hit = surface.hitTest(localRow);
    if (hit.zone !== "outside" && (refreshed === undefined || inRenderedLayout || inBounds)) {
      return { hit, owned: true, capturesOutside };
    }
    if (inBounds || inRenderedLayout) {
      return { hit: { index: undefined, zone: "item" }, owned: true, capturesOutside };
    }
    return { hit, owned: false, capturesOutside };
  };

  const applyIntent = (intent: ReturnType<ListSurface["table"]["key"]>): boolean => {
    const changed = surface.apply(intent);
    if (changed) options.requestRender?.();
    return changed;
  };

  const applyPointer = (mouse: PositionedMouse): boolean => {
    if (mode === undefined) return false;
    if (options.isPointerOwner?.() === false) {
      const hadCapture = capture !== undefined;
      capture = undefined;
      capturePosition = undefined;
      hovered = undefined;
      return hadCapture && mouse.release;
    }
    if (surface.layer.pointer === "click" && mouse.motion) {
      return capture !== undefined;
    }

    if (mouse.release) {
      const retained = capture;
      const pressedAt = capturePosition;
      if (retained === undefined) return false;
      capture = undefined;
      capturePosition = undefined;
      hovered = undefined;
      const { hit } = hitAt(mouse);
      const samePressPosition = pressedAt?.column === mouse.column && pressedAt.row === mouse.row;
      const releaseHit = samePressPosition && hit.zone === "outside" ? retained : hit;
      const intent = surface.table.pointer(mouse, releaseHit, retained);
      if (intent === undefined) return true;
      applyIntent(intent);
      return true;
    }

    const { hit, owned, capturesOutside } = hitAt(mouse);
    if (mouse.motion) {
      if (capture !== undefined) return true;
      if (sameHit(hovered, hit)) return owned;
      hovered = hit;
      const intent = surface.table.pointer(mouse, hit);
      if (intent === undefined) return owned || capturesOutside;
      applyIntent(intent);
      return true;
    }

    if (mouse.wheel !== null) {
      const intent = surface.table.pointer(mouse, hit);
      if (intent === undefined) return owned || capturesOutside;
      applyIntent(intent);
      return true;
    }

    if (!mouse.leftClick) return false;
    const canCapture = owned || capturesOutside || surface.table.canCapture(hit);
    if (!canCapture) return false;
    capture = hit;
    capturePosition = { column: mouse.column, row: mouse.row };
    hovered = hit;
    if (hit.index !== undefined) {
      const focus = surface.table.pointer({ ...mouse, motion: true, leftClick: false }, hit);
      if (focus?.kind === "point") applyIntent(focus);
    }
    return true;
  };

  const apply = (data: string): boolean => {
    if (disposed) return false;
    try {
      const reports = parseMouseBatch(data);
      if (reports !== undefined) {
        if (reports.length === 0) return false;
        let consumed = false;
        for (const mouse of reports) consumed = applyPointer(mouse) || consumed;
        return consumed;
      }
      const intent = surface.table.key(data);
      if (intent.kind === "text") return false;
      applyIntent(intent);
      return true;
    } catch (error) {
      capture = undefined;
      capturePosition = undefined;
      hovered = undefined;
      options.onError?.(asError(error));
      return false;
    }
  };

  let unsubscribe: (() => void) | undefined;
  try {
    if (mode !== undefined && options.onTerminalInput !== undefined) {
      unsubscribe = options.onTerminalInput((data) =>
        parseMouseBatch(data) === undefined
          ? undefined
          : apply(data)
            ? { consume: true }
            : undefined,
      );
    }
  } catch (error) {
    releaseTracking();
    throw error;
  }

  return {
    component,
    handle: apply,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        unsubscribe?.();
      } finally {
        capture = undefined;
        capturePosition = undefined;
        hovered = undefined;
        try {
          releaseTracking();
        } finally {
          component.dispose?.();
        }
      }
    },
  };
}
