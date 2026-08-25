import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";

// Settings passes the content pane, not the full terminal width; 88 keeps a
// 30-cell provider column and a useful model column inside a 120-cell board.
export const MODELS_SPLIT_MIN_COLUMNS = 88;

export function padSettingsModelsPane(line: string, width: number): string {
  const truncated = truncateToWidth(line, width, "");
  return `${truncated}${" ".repeat(Math.max(0, width - visibleWidth(truncated)))}`;
}

export function settingsModelsListRowBudget(rows: number | undefined): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return 10;
  return Math.max(3, Math.floor(rows) - 16);
}

/** Fill the assigned pane while keeping its closing border visible. */
export function fitSettingsModelsViewport(lines: readonly string[], rows: number): string[] {
  if (lines.length === rows) return [...lines];
  if (rows === 1) return [lines[0] ?? ""];
  const bottom = lines.at(-1) ?? "";
  if (lines.length > rows) return [...lines.slice(0, rows - 1), bottom];
  return [...lines.slice(0, -1), ...Array.from({ length: rows - lines.length }, () => ""), bottom];
}
