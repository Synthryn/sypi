import { useRenderContext } from "sytui";
import { composerMaxRows } from "../../config/domains/composer.ts";

const BAND_MIN = 6;
const BAND_MAX = 18;
/** Rows the rest of the screen keeps on a roomy terminal. */
const RESERVED = 12;
/** Rows kept for the transcript and status on a small terminal. */
const CHROME_MIN = 4;
const FLOOR = 3;

/**
 * How tall Minimal's prompt may grow on a terminal of `terminalRows`: 6 to 18 rows, less on a
 * small terminal so the rest keeps room. A `composer.maxRows` other than its default wins.
 * shortcut: a value set to exactly the default counts as unset, until config can tell the two apart.
 */
export function minimalMaxRows(terminalRows: number, configured: number): number {
  if (configured !== composerMaxRows.default) return configured;
  const comfortable = Math.max(BAND_MIN, Math.min(BAND_MAX, terminalRows - RESERVED));
  return Math.max(FLOOR, Math.min(comfortable, terminalRows - CHROME_MIN));
}

/** Rows the prompt takes for `visual` text rows: between the minimum and the cap, which Minimal sets from the terminal. */
export function usePromptRows(
  minimal: boolean,
  config: { readonly minRows: number; readonly maxRows: number },
  visual: number,
): number {
  const { rows } = useRenderContext().viewport;
  const cap = minimal ? minimalMaxRows(rows, config.maxRows) : config.maxRows;
  return Math.min(Math.max(config.minRows, cap), Math.max(config.minRows, visual));
}
