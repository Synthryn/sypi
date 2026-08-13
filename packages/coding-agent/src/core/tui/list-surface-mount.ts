import { tuiComponent, type ManagedComponent } from "./component.ts";
import { type SgrMouseEvent } from "./list-surface-event.ts";
import type { ListSurface } from "./list-surface.ts";

/** The SGR-1006 report prefix. Kept here so package input has no root import. */
const MOUSE_PREFIX = "\x1b[<";
const MOUSE_BODY = /^(\d+);(\d+);(\d+)([Mm])$/;

/** Full-motion SGR tracking, enabled only while a full surface is mounted. */
export const LIST_SURFACE_MOUSE_ON = "\x1b[?1000h\x1b[?1003h\x1b[?1006h";
export const LIST_SURFACE_MOUSE_OFF = "\x1b[?1006l\x1b[?1003l\x1b[?1000l";
/** Click-only SGR tracking preserves native scroll and selection gestures. */
export const LIST_SURFACE_MOUSE_ON_CLICK = "\x1b[?1000h\x1b[?1006h";
export const LIST_SURFACE_MOUSE_OFF_CLICK = "\x1b[?1006l\x1b[?1000l";

interface PositionedMouse extends SgrMouseEvent {
  readonly row: number;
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
export type ListSurfaceComponent = ManagedComponent & { readonly surface: ListSurface };

/** A mounted input bridge. `handle` returns whether it consumed the bytes. */
export interface ListSurfaceMount {
  readonly component: ListSurfaceComponent;
  handle(data: string): boolean;
  dispose(): void;
}

export interface ListSurfaceMountOptions {
  /** Terminal rows before the surface; removed from SGR's one-based row. */
  readonly rowOffset?: number;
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
    row: wireRow - 1,
    release,
    wheel,
    motion,
    leftClick: !release && wheel === null && !motion && (button & 3) === 0,
  };
}

function tracking(
  pointer: ListSurface["layer"]["pointer"],
): { on: string; off: string } | undefined {
  if (pointer === "full") return { on: LIST_SURFACE_MOUSE_ON, off: LIST_SURFACE_MOUSE_OFF };
  if (pointer === "click")
    return { on: LIST_SURFACE_MOUSE_ON_CLICK, off: LIST_SURFACE_MOUSE_OFF_CLICK };
  return undefined;
}

/** Render a surface with the standard width-safe component cache. */
export function surfaceComponent(
  surface: ListSurface,
  onDispose?: () => void,
): ListSurfaceComponent {
  const component = tuiComponent({
    render: surface.builder(),
    stateKey: () => surface.stateHash(),
    ...(onDispose === undefined ? {} : { dispose: onDispose }),
  }) as ListSurfaceComponent;
  Object.defineProperty(component, "surface", { value: surface });
  return component;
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
  const offset = Math.max(0, Math.floor(options.rowOffset ?? 0));
  const mode = tracking(surface.layer.pointer);
  const write = options.terminal?.write
    ? (data: string): void => options.terminal?.write(data)
    : undefined;
  let disposed = false;

  const apply = (data: string): boolean => {
    if (disposed) return false;
    try {
      const mouse = parseMouse(data);
      if (mouse !== undefined) {
        if (
          mode === undefined ||
          (surface.layer.pointer === "click" && (mouse.motion || mouse.wheel !== null))
        )
          return false;
        const intent = surface.table.pointer(mouse, surface.hitTest(mouse.row - offset));
        if (intent === undefined) return false;
        surface.apply(intent);
        options.requestRender?.();
        return true;
      }
      const intent = surface.table.key(data);
      if (intent.kind === "text") return false;
      surface.apply(intent);
      options.requestRender?.();
      return true;
    } catch (error) {
      options.onError?.(asError(error));
      return false;
    }
  };

  if (mode !== undefined) write?.(mode.on);
  let unsubscribe: (() => void) | undefined;
  try {
    if (mode !== undefined && options.onTerminalInput !== undefined) {
      unsubscribe = options.onTerminalInput((data) =>
        parseMouse(data) === undefined ? undefined : apply(data) ? { consume: true } : undefined,
      );
    }
  } catch (error) {
    if (mode !== undefined) write?.(mode.off);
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
        if (mode !== undefined) write?.(mode.off);
        component.dispose?.();
      }
    },
  };
}
