import { useContext } from "react";
import { useRenderContext, type ControlSize } from "@synthryn/sytui";
import type { SypiConfig } from "../config/schema.ts";
import { useEnvironment } from "../theme/context.tsx";
import type { Theme } from "../theme/tokens.ts";
import { LowControls } from "./card-rows.ts";
import type { Cols } from "./space.ts";

/** The sizes every control and region of the kit follows, resolved from the settings and the window. */
interface Metrics {
  /** The window is narrow (a phone) or the setting asks for large targets: controls are tall and wide. */
  readonly touch: boolean;
  /** Fingers press the controls, also where the window is too short for tall ones. */
  readonly fingers: boolean;
  /** SyTUI's button size: `default` is three rows, `small` one. */
  readonly button: ControlSize;
  /** Rows a button occupies. */
  readonly buttonRows: number;
  /** Columns a tap target keeps at least. */
  readonly minColumns: number;
  /** Rows of the header's content: the mark's height, or one row when compact. */
  readonly headerRows: number;
  /** Rows of the header mark: one, like a line of text, whatever the header's height. */
  readonly markRows: number;
  /** Columns of padding at each side of a page. */
  readonly page: Cols;
  /** The window is too short for rows that are only air. */
  readonly tight: boolean;
}

/** Rows of an icon or text control that is as small as a control may be anywhere. */
const FLOOR_ROWS = 1;
const FLOOR_COLUMNS = 3;
/** Below this height a narrow window keeps one-row controls: tall ones would push the message box out. */
const TOUCH_MIN_ROWS = 18;
/** Rows more than usual that the header and the message box take where their controls are tall. */
export const TOUCH_EXTRA_ROWS = 5;
/** Below this height the message box and the docked cards drop the rows that are only air. */
export const AIRY_MIN_ROWS = 16;

/** Rows of air a docked card holds: above its answers and under itself. They are not its content's. */
export const dockAir = (rows: number): number => (rows < AIRY_MIN_ROWS ? 0 : 2);

/** Rows the header, the message box with its buttons and the status bar keep beside a docked card. */
const BESIDE_DOCK_ROWS = 7;

/** The rows of the window as each of two waiting cards sees them: they share what the rest leaves. */
export const sharedRows = (rows: number): number =>
  BESIDE_DOCK_ROWS + Math.floor((rows - BESIDE_DOCK_ROWS) / 2);

/** The most rows a docked card of `max` content rows takes with its air. */
export const dockRows = (max: number, rows: number): number =>
  Math.min(max + dockAir(rows), Math.max(4, rows - BESIDE_DOCK_ROWS, Math.ceil(rows / 2)));

export function metricsFor(
  config: SypiConfig,
  columns: number,
  rows: number,
  /** The controls give their rows to a waiting card ({@link LowControls}). */
  low = false,
): Metrics {
  const { ui, responsive } = config;
  const narrow = columns < responsive.narrowColumns;
  const always = ui.minTarget === "always";
  const fingers = always || (ui.minTarget === "auto" && narrow);
  const touch = always || (fingers && rows >= TOUCH_MIN_ROWS && !low);
  const wanted = ui.buttonSize === "regular" ? 3 : FLOOR_ROWS;
  const buttonRows = touch ? Math.max(wanted, ui.minTargetRows) : wanted;
  const compactHeader =
    ui.headerSize === "compact" || (ui.headerSize === "auto" && rows < responsive.compactBelowRows);
  return {
    touch,
    fingers,
    button: buttonRows > FLOOR_ROWS ? "default" : "small",
    buttonRows,
    minColumns: touch ? ui.minTargetColumns : FLOOR_COLUMNS,
    headerRows: compactHeader || config.gem.mark === "none" ? FLOOR_ROWS : config.gem.rows,
    markRows: FLOOR_ROWS,
    page: narrow ? 1 : 2,
    tight: rows < AIRY_MIN_ROWS,
  };
}

/**
 * What a header or a toolbar line gives its controls: two rows on pixels where the window has room,
 * else one. Cells never get a second row here.
 */
export function useBarHeight(): "double" | "compact" {
  const { config, graphics } = useEnvironment();
  const { rows } = useRenderContext().viewport;
  const { ui, responsive } = config;
  return graphics &&
    rows >= responsive.compactBelowRows &&
    ui.buttonSize === "regular" &&
    ui.headerSize !== "compact"
    ? "double"
    : "compact";
}

/**
 * What the message box gives its controls. Two rows cost it nothing on pixels, where one row of text
 * has a row of air above and below anyway, so unlike the header it keeps them in a low window, down
 * to where even that air goes.
 */
export function useBoxHeight(): "double" | "compact" {
  const { config, graphics } = useEnvironment();
  const { tight } = useMetrics();
  return graphics && !tight && config.ui.buttonSize === "regular" ? "double" : "compact";
}

/** The row-height tokens of the density. A touch window keeps the tall ones: targets never shrink. */
export function useRowHeights(): Theme["spacing"]["comfortable"] {
  const { config, theme } = useEnvironment();
  const { touch } = useMetrics();
  return theme.spacing[touch ? "comfortable" : config.density];
}

export function useMetrics(): Metrics {
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  return metricsFor(config, columns, rows, useContext(LowControls));
}
