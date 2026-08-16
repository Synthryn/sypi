import type {
  CancelClaim,
  Component,
  KeybindingsManager,
  OverlayHandle,
  OverlayOptions,
  RenderContext,
  SizeValue,
  TUI,
} from "@synthryn/sypi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { withManagedCommandOutputCapture } from "../output-guard.ts";
import { card } from "./card.ts";
import type { LineBuilder } from "./component.ts";
import { forwardInteractionContracts } from "./interaction.ts";
import { bindSurfacePainter, bindTheme, span } from "./span.ts";

export type OverlayComponent = Component & { dispose?(): void };

export type OverlayFactory<T> = (
  tui: TUI,
  theme: Theme,
  keybindings: KeybindingsManager,
  done: (value: T) => void,
) => OverlayComponent | Promise<OverlayComponent>;

export interface OverlayHostOptions {
  overlayOptions?: OverlayOptions | (() => OverlayOptions);
  onHandle?: (handle: OverlayHandle) => void;
}

export interface OverlayHost {
  custom<T>(
    factory: OverlayFactory<T>,
    options?: OverlayHostOptions & { overlay?: boolean },
  ): Promise<T>;
  notify?(message: string, level: "warning"): void;
}

export interface OverlayController<T> {
  readonly result: Promise<T>;
  cancel(): void;
}

export interface OverlayViewport {
  readonly columns?: number;
  readonly rows?: number;
}

export interface FramedOverlayOptions<T> {
  readonly title: string;
  /** Semantic modal footprint. Medium is the default comfortable board. */
  readonly size?: ModalSize;
  /** Optional host lease for surfaces whose pointer policy differs by mode. */
  readonly pointerPolicy?: OverlayOptions["pointerPolicy"];
  readonly legend?: LineBuilder;
  readonly cancelValue: () => T;
  readonly onHandle?: (handle: OverlayHandle) => void;
  readonly viewport?: () => OverlayViewport;
}

/** Shared modal footprints. Callers name intent; this module owns terminal geometry. */
export type ModalSize = "small" | "medium" | "large" | "full";

export type BoardRoute = "overlay" | "dialog" | "headless";

export interface BoardRuntime {
  readonly hasUI: boolean;
  readonly mode: string;
}

export interface RunBoardOptions<T> {
  readonly runtime: BoardRuntime;
  readonly host: OverlayHost;
  readonly factory: OverlayFactory<T>;
  readonly frame: FramedOverlayOptions<T>;
  readonly dialog: () => Promise<T>;
  readonly headless: () => T | Promise<T>;
}

export interface BoardRun<T> {
  readonly route: BoardRoute;
  readonly value: T;
}

const SMALL_WIDTH_CAP = 60;
const SMALL_WIDTH_FRACTION = 0.45;
const SMALL_MIN_WIDTH = 32;
const MEDIUM_WIDTH_CAP = 90;
const MEDIUM_WIDTH_FRACTION = 0.7;
const MEDIUM_MIN_WIDTH = 40;
const LARGE_WIDTH_CAP = 120;
const LARGE_WIDTH_FRACTION = 0.9;
const LARGE_MIN_WIDTH = 60;
const NARROW_COLUMNS = 60;
const SHORT_ROWS = 20;
const SMALL_MAX_HEIGHT: SizeValue = "60%";
const MEDIUM_MAX_HEIGHT: SizeValue = "80%";
const LARGE_MAX_HEIGHT: SizeValue = "90%";
const CENTERED_BODY_PADDING = 2;
const CENTERED_CHROME_ROWS = 5;
const ROW_BUDGET_FLOOR = 3;
const ROW_BUDGET_MAX = 12;
let openBoards = 0;

/** Number of package-routed boards whose focused lifecycle is still open. */
export function openBoardCount(): number {
  return openBoards;
}

/** Visible list rows after centered-board chrome, capped for stable navigation. */
export function rowBudget(rows: number | undefined = process.stdout.rows): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return ROW_BUDGET_MAX;
  const derived = Math.floor(rows) - CENTERED_CHROME_ROWS;
  return Math.min(ROW_BUDGET_MAX, Math.max(ROW_BUDGET_FLOOR, derived));
}

/**
 * Rows a medium centered modal's inner component may render before the
 * overlay clips the card's bottom border: the overlay caps the whole card at
 * `modalOverlayMaxHeight`, and the frame spends the chrome rows around the
 * body. A component that sizes itself to the raw viewport always overflows.
 */
export function modalBodyRows(rows?: number): number;
export function modalBodyRows(size: ModalSize, rows?: number): number;
export function modalBodyRows(sizeOrRows: ModalSize | number = "medium", rows?: number): number {
  const size = typeof sizeOrRows === "number" ? "medium" : sizeOrRows;
  const viewportRows = typeof sizeOrRows === "number" ? sizeOrRows : rows;
  const viewport =
    typeof viewportRows === "number" && Number.isFinite(viewportRows) && viewportRows > 0
      ? Math.floor(viewportRows)
      : 40;
  const cap = modalOverlayMaxHeight(size, viewport);
  const capRows =
    typeof cap === "number" ? cap : Math.floor((viewport * Number.parseInt(cap, 10)) / 100);
  return Math.max(ROW_BUDGET_FLOOR, capRows - CENTERED_CHROME_ROWS);
}

/** Resolve shared modal width without leaking terminal-capability variants to callers. */
export function modalOverlayWidth(size: ModalSize, columns: number | undefined): SizeValue {
  if (size === "full") {
    return columns === undefined || !Number.isFinite(columns) || columns <= 0
      ? "100%"
      : Math.floor(columns);
  }
  if (columns === undefined || !Number.isFinite(columns) || columns <= 0) {
    return size === "small" ? "45%" : size === "large" ? "90%" : "70%";
  }
  const available = Math.floor(columns);
  if (available < NARROW_COLUMNS) return available;
  const [minimum, cap, fraction] =
    size === "small"
      ? [SMALL_MIN_WIDTH, SMALL_WIDTH_CAP, SMALL_WIDTH_FRACTION]
      : size === "large"
        ? [LARGE_MIN_WIDTH, LARGE_WIDTH_CAP, LARGE_WIDTH_FRACTION]
        : [MEDIUM_MIN_WIDTH, MEDIUM_WIDTH_CAP, MEDIUM_WIDTH_FRACTION];
  return Math.min(available, Math.max(minimum, Math.min(cap, Math.floor(available * fraction))));
}

/** Resolve shared modal maximum height, expanding only when viewport requires it. */
export function modalOverlayMaxHeight(size: ModalSize, rows: number | undefined): SizeValue {
  if (size === "full") return "100%";
  if (rows !== undefined && Number.isFinite(rows) && rows > 0 && rows < SHORT_ROWS) return "100%";
  return size === "small"
    ? SMALL_MAX_HEIGHT
    : size === "large"
      ? LARGE_MAX_HEIGHT
      : MEDIUM_MAX_HEIGHT;
}

/** Build centered overlay options from semantic modal size and current viewport. */
export function modalOverlayOptions(
  size: ModalSize,
  viewport: OverlayViewport = {},
): OverlayOptions {
  const minWidth =
    viewport.columns === undefined
      ? size === "small"
        ? SMALL_MIN_WIDTH
        : size === "medium"
          ? MEDIUM_MIN_WIDTH
          : size === "large"
            ? LARGE_MIN_WIDTH
            : undefined
      : undefined;
  return {
    anchor: "center",
    width: modalOverlayWidth(size, viewport.columns),
    maxHeight: modalOverlayMaxHeight(size, viewport.rows),
    dimBackground: true,
    ...(minWidth === undefined ? {} : { minWidth }),
    // Full is the fallback; a mode-switching component may still opt out.
    ...(size === "full" ? { fullscreen: true } : {}),
  };
}

function framedOverlay(
  inner: OverlayComponent,
  theme: Theme,
  options: FramedOverlayOptions<unknown>,
  fallbackCancel: { readonly isActive: () => boolean; readonly settle: () => void },
): OverlayComponent {
  const bound = bindTheme(theme);
  let disposed = false;
  const renderInner = (
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] => {
    if (rows === undefined || inner.renderViewport === undefined)
      return inner.render(Math.max(1, width), context);
    return inner.renderViewport(Math.max(1, width), Math.max(1, rows), context);
  };
  const renderCard = (
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] => {
    const frameInner = Math.max(1, width - 4);
    const contentWidth = Math.max(1, frameInner - CENTERED_BODY_PADDING);
    const indentation = " ".repeat(CENTERED_BODY_PADDING);
    const legend = options.legend?.(Math.max(1, frameInner - 2))[0];
    const bodyRows = rows === undefined ? undefined : Math.max(1, rows - 4);
    const panelBackground = bindSurfacePainter(theme, "panelBg", width);
    return card({
      title: span("accent", options.title),
      body: [
        "",
        ...renderInner(contentWidth, bodyRows, context?.offset(2, 2 + CENTERED_BODY_PADDING)).map(
          (line) => indentation + line,
        ),
        "",
      ],
      theme: bound,
      ...(panelBackground === undefined ? {} : { panelBackground }),
      ...(legend === undefined || legend === "" ? {} : { hint: legend }),
    })(width);
  };
  const framed: OverlayComponent = {
    render(width: number, context?: RenderContext): string[] {
      if (options.size === "full") {
        // Full destinations own the whole viewport; a card frame
        // around short content reads as a centered modal on a tall
        // terminal. The board paints edge to edge with unshifted pointer
        // rows, so mouse coordinates map 1:1 from screen row 0.
        return inner.render(Math.max(1, width), context);
      }
      return renderCard(width, undefined, context);
    },
    renderViewport(width: number, rows: number, context?: RenderContext): string[] {
      if (options.size === "full") {
        return renderInner(width, rows, context);
      }
      return renderCard(width, rows, context);
    },
    invalidate(): void {
      inner.invalidate();
    },
  };
  const fallbackCancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: fallbackCancel.isActive,
    settle: (gesture): void => {
      if (gesture.kind === "keyboard" && inner.handleInput !== undefined) {
        inner.handleInput(gesture.data);
        return;
      }
      fallbackCancel.settle();
    },
  };
  forwardInteractionContracts(framed, inner);
  Object.defineProperty(framed, "cancelClaim", {
    configurable: true,
    enumerable: true,
    get: (): CancelClaim | undefined => inner.cancelClaim ?? fallbackCancelClaim,
  });
  if (inner.handleInput !== undefined) {
    framed.handleInput = (data: string): void => {
      inner.handleInput?.(data);
    };
  }
  if (inner.dispose !== undefined) {
    framed.dispose = (): void => {
      if (disposed) return;
      disposed = true;
      inner.dispose?.();
    };
  }
  return framed;
}

function mountCustom<T>(
  host: OverlayHost,
  factory: OverlayFactory<T>,
  options: OverlayHostOptions & { cancelValue: () => T },
  overlay: boolean,
): OverlayController<T> {
  let finish: ((value: T) => void) | undefined;
  let handle: OverlayHandle | undefined;
  let cancelRequested = false;
  let closed = false;
  const result = host
    .custom<T>(
      (tui, theme, keybindings, done) => {
        finish = done;
        if (cancelRequested) done(options.cancelValue());
        return factory(tui, theme, keybindings, done);
      },
      {
        overlay,
        ...(options.overlayOptions === undefined ? {} : { overlayOptions: options.overlayOptions }),
        onHandle: (next) => {
          handle = next;
          options.onHandle?.(next);
          if (cancelRequested) next.hide();
        },
      },
    )
    .then((value) => {
      closed = true;
      return value;
    });
  return {
    result,
    cancel: (): void => {
      if (closed || cancelRequested) return;
      cancelRequested = true;
      handle?.hide();
      finish?.(options.cancelValue());
    },
  };
}

/** Mount a focused overlay with a host-independent cancellation path. */
export function mountOverlay<T>(
  host: OverlayHost,
  factory: OverlayFactory<T>,
  options: OverlayHostOptions & { cancelValue: () => T },
): OverlayController<T> {
  return mountCustom(host, factory, options, true);
}

/** Mount framed chrome centered, retrying once as anchored on host version drift. */
export function mountFramedOverlay<T>(
  host: OverlayHost,
  factory: OverlayFactory<T>,
  options: FramedOverlayOptions<T>,
): OverlayController<T> {
  let active: OverlayController<T> | undefined;
  let cancelRequested = false;
  let cancelResult: { readonly value: T } | undefined;
  const cancelValue = (): T => {
    cancelResult ??= { value: options.cancelValue() };
    return cancelResult.value;
  };
  const framedFactory: OverlayFactory<T> = async (tui, theme, keybindings, done) => {
    let settled = false;
    const finish = (value: T): void => {
      if (settled) return;
      settled = true;
      done(value);
    };
    const inner = await factory(tui, theme, keybindings, finish);
    return framedOverlay(inner, theme, options, {
      isActive: () => !settled,
      settle: () => finish(cancelValue()),
    });
  };
  const mount = (overlay: boolean): OverlayController<T> =>
    mountCustom(
      host,
      framedFactory,
      {
        cancelValue,
        ...(options.onHandle === undefined ? {} : { onHandle: options.onHandle }),
        ...(overlay
          ? {
              overlayOptions: () => ({
                ...modalOverlayOptions(options.size ?? "medium", options.viewport?.() ?? {}),
                ...(options.pointerPolicy === undefined
                  ? {}
                  : { pointerPolicy: options.pointerPolicy }),
              }),
            }
          : {}),
      },
      overlay,
    );
  const result = (async (): Promise<T> => {
    try {
      active = mount(true);
      return await active.result;
    } catch (error: unknown) {
      if (cancelRequested) return cancelValue();
      const reason = error instanceof Error ? error.message : "centered overlay unsupported";
      host.notify?.(`tui: ${reason}; using anchored layout`, "warning");
      active = mount(false);
      if (cancelRequested) active.cancel();
      return active.result;
    }
  })();
  return {
    result,
    cancel: (): void => {
      if (cancelRequested) return;
      cancelRequested = true;
      active?.cancel();
    },
  };
}

/** Route a board through framed TUI, dialog, or headless presentation. */
export async function runBoard<T>(options: RunBoardOptions<T>): Promise<BoardRun<T>> {
  if (!options.runtime.hasUI) {
    return { route: "headless", value: await options.headless() };
  }
  if (options.runtime.mode !== "tui") {
    return { route: "dialog", value: await options.dialog() };
  }
  openBoards += 1;
  try {
    return {
      route: "overlay",
      value: await withManagedCommandOutputCapture(
        () => mountFramedOverlay(options.host, options.factory, options.frame).result,
      ),
    };
  } finally {
    openBoards -= 1;
  }
}
