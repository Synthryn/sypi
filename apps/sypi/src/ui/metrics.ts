import { useRenderContext } from "sytui";
import type { SypiConfig } from "../config/schema.ts";
import { useEnvironment } from "../theme/context.tsx";
import type { Cols } from "./space.ts";

/** The sizes every control and region of the kit follows, resolved from the settings and the window. */
export interface Metrics {
  /** The window is narrow (a phone) or the setting asks for large targets: controls are tall and wide. */
  readonly touch: boolean;
  /** SyTUI's button size: `md` is three rows, `sm` one. */
  readonly button: "md" | "sm";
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
}

/** Rows of an icon or text control that is as small as a control may be anywhere. */
const FLOOR_ROWS = 1;
const FLOOR_COLUMNS = 3;

/** The metrics for a window of `columns` x `rows` under `config`. */
export function metricsFor(config: SypiConfig, columns: number, rows: number): Metrics {
  const { ui, responsive } = config;
  const narrow = columns < responsive.narrowColumns;
  const touch = ui.minTarget === "always" || (ui.minTarget === "auto" && narrow);
  const wanted = ui.buttonSize === "regular" ? 3 : FLOOR_ROWS;
  const buttonRows = touch ? Math.max(wanted, ui.minTargetRows) : wanted;
  const compactHeader =
    ui.headerSize === "compact" || (ui.headerSize === "auto" && rows < responsive.compactBelowRows);
  return {
    touch,
    button: buttonRows > FLOOR_ROWS ? "md" : "sm",
    buttonRows,
    minColumns: touch ? ui.minTargetColumns : FLOOR_COLUMNS,
    headerRows: compactHeader || config.gem.mark === "none" ? FLOOR_ROWS : config.gem.rows,
    markRows: FLOOR_ROWS,
    page: narrow ? 1 : 2,
  };
}

/** The metrics of the window being drawn. */
export function useMetrics(): Metrics {
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  return metricsFor(config, columns, rows);
}
