import { useRenderContext } from "@synthryn/sytui";
import type { SypiConfig } from "../config/schema.ts";
import { useEnvironment } from "../theme/context.tsx";

/** Whether a window this size counts as small: the density follows it when the setting is on. */
export const isSmall = (
  responsive: SypiConfig["responsive"],
  columns: number,
  rows: number,
): boolean =>
  responsive.autoCompact &&
  (columns < responsive.compactBelowColumns || rows < responsive.compactBelowRows);

/** Whether the window is short enough that rows are worth more than the empty room in a field. */
export const isShort = (responsive: SypiConfig["responsive"], rows: number): boolean =>
  responsive.autoCompact && rows < responsive.compactBelowRows;

/**
 * The settings as a window this size asks for them: compact density while small, and one row for
 * an empty composer while short. Every view reads them through the environment, so none repeats it.
 */
export function withWindowFit(config: SypiConfig, columns: number, rows: number): SypiConfig {
  const density = isSmall(config.responsive, columns, rows) ? "compact" : config.density;
  const minRows = isShort(config.responsive, rows) ? 1 : config.composer.minRows;
  return density === config.density && minRows === config.composer.minRows
    ? config
    : { ...config, density, composer: { ...config.composer, minRows } };
}

/** True while the window is narrower than `responsive.narrowColumns`: rows stack, hints thin out. */
export function useNarrow(): boolean {
  const { config } = useEnvironment();
  return useRenderContext().viewport.columns < config.responsive.narrowColumns;
}

/** The column gap of a spacing token: wrapped rows of buttons keep no blank row between them. */
export const columnGap = (gap: string): string =>
  gap === "gap-1" ? "gap-x-1" : gap === "gap-2" ? "gap-x-2" : gap === "gap-0" ? "gap-x-0" : gap;

/** Whether panes sit beside the conversation: the setting says so and the window is not narrow. */
export const panesBeside = (config: SypiConfig, columns: number): boolean =>
  config.panes.placement === "right" && columns >= config.responsive.narrowColumns;

/**
 * The box of a top bar `rows` tall that holds one-row controls: the padding is split above and
 * below (half a row is a pixel offset on graphics, rounded on cells), so the text sits on the bar's
 * middle line. Touch controls are as tall as the bar already, so they keep none.
 */
export const barBox = (
  rows: number,
  touch: boolean,
): { minHeight: string; paddingTop: string; paddingBottom: string } => {
  const pad = touch ? "0rem" : `${(rows - 1) / 2}rem`;
  return { minHeight: `${rows}rem`, paddingTop: pad, paddingBottom: pad };
};
