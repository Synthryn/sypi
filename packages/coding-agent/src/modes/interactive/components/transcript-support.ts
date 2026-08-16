import {
  Spacer,
  Text,
  type Component,
  getKeybindings,
  type VirtualizedLines,
} from "@synthryn/sypi-tui";
import { formatKeyText } from "./keybinding-hints.ts";
import type { TranscriptLineIndex } from "./transcript-render-cache.ts";

export type TranscriptRowState = "settled" | "live" | "final" | "late-result";

export type TranscriptOutcome = "complete" | "interrupted" | "failed";

export interface TranscriptRow {
  readonly component: Component;
  readonly state: TranscriptRowState;
  readonly outcome?: TranscriptOutcome;
}

export interface TranscriptOpenRequest {
  readonly index: number;
  readonly row: TranscriptRow;
}

export function transcriptLegend(): readonly string[] {
  const selectionKey = getKeybindings().getKeys("tui.pointer.textSelection")[0];
  return selectionKey === undefined
    ? ["enter send", "esc cancel"]
    : ["enter send", "esc cancel", `${formatKeyText(selectionKey)} select text`];
}

export function columnsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

export function rowsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

export function transcriptViewportLines(
  currentIndex: () => TranscriptLineIndex | undefined,
  lineAt: (index: TranscriptLineIndex, line: number) => string | undefined,
): VirtualizedLines {
  return {
    get length(): number {
      return currentIndex()?.totalRows ?? 0;
    },
    lineAt: (line) => {
      const index = currentIndex();
      return index === undefined ? undefined : lineAt(index, line);
    },
  };
}

export function rowForLine(index: TranscriptLineIndex, line: number): number {
  const rowCount = Math.max(0, index.offsets.length - 1);
  if (rowCount === 0) return 0;
  let low = 0;
  let high = rowCount - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const end = index.offsets[middle + 1] ?? 0;
    if (end <= line) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function isStable(state: TranscriptRowState): boolean {
  return state !== "live";
}

export function isNoticeRow(component: Component): boolean {
  return component instanceof Text || component instanceof Spacer;
}
