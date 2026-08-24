import { truncateGraphemes } from "@sytui/core";
import type { UIKey, UILayoutStyle, UISemantics } from "@sytui/jsx";

export function badgeClassName(
  tone: "default" | "accent" | "success" | "warning" | "danger" | undefined,
): string {
  switch (tone) {
    case "accent":
      return "row p-0 fg-accent border-accent";
    case "success":
      return "row p-0 fg-success border-success";
    case "warning":
      return "row p-0 fg-warning border-warning";
    case "danger":
      return "row p-0 fg-danger border-danger";
    case "default":
    case undefined:
      return "row p-0 fg-text border-border";
  }
}

export function dividerLayout(
  orientation: "horizontal" | "vertical" | undefined,
  length: number,
): UILayoutStyle {
  return orientation === "vertical"
    ? {
        direction: "column",
        width: { kind: "cells", value: 1 },
        height: { kind: "cells", value: length },
        overflow: "clip",
      }
    : {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "cells", value: 1 },
        overflow: "clip",
      };
}

export function meterSemantics(
  source: UISemantics | undefined,
  label: string,
  value: string,
  range: string,
  current: number,
  maximum: number,
): UISemantics {
  return {
    ...source,
    role: "progressbar",
    name: source?.name ?? label,
    value: source?.value ?? value,
    description:
      source?.description ??
      `${formatNumber(current)} of ${range} (maximum ${formatNumber(maximum)})`,
  };
}

export function meterTrack(
  ratio: number,
  width: number,
  compact: boolean,
  showValue: boolean,
  value: string,
): string {
  const filled = Math.round(ratio * width);
  const track = "#".repeat(filled).padEnd(width, ".");
  return compact || !showValue ? track : `${track} ${value}`;
}

export function boundedTrackWidth(
  requested: number,
  columns: number,
  compact: boolean,
  showValue: boolean,
  maximum = 128,
): number {
  const safeRequested = boundedCount(requested, maximum);
  const available = Math.max(3, columns - (compact || !showValue ? 0 : 8));
  return Math.max(3, Math.min(safeRequested, available));
}

export function pageTokens(
  page: number,
  pageCount: number,
  compact: boolean,
  showEdges: boolean,
): readonly (number | "ellipsis")[] {
  if ((!compact && pageCount <= 16) || (compact && pageCount <= 5)) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const visible = new Set<number>([page, page - 1, page + 1]);
  if (showEdges) {
    visible.add(1);
    visible.add(pageCount);
  }
  const values: number[] = [];
  for (const candidate of visible) {
    if (candidate < 1 || candidate > pageCount) continue;
    let insertion = values.length;
    for (let index = 0; index < values.length; index += 1) {
      const existing = values[index];
      if (existing !== undefined && candidate < existing) {
        insertion = index;
        break;
      }
    }
    values.splice(insertion, 0, candidate);
  }
  const tokens: (number | "ellipsis")[] = [];
  let previous = 0;
  for (const value of values) {
    if (value - previous > 1) tokens.push("ellipsis");
    tokens.push(value);
    previous = value;
  }
  return tokens;
}

export function displayPageLabel(label: string): string {
  if (label === "previous page") return "<";
  if (label === "next page") return ">";
  if (label === "first page") return "<<";
  if (label === "last page") return ">>";
  return label.replace(/^page /u, "");
}

export function boundedDividerLength(value: number): number {
  return boundedCount(value, 512);
}

export function boundedCount(value: number, maximum: number): number {
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(maximum, value)) : 1;
}

export function boundedIndex(value: number, length: number): number {
  if (length <= 0) return 0;
  return Math.abs(Number.isSafeInteger(value) ? value : 0) % length;
}

export function clampInt(value: number, minimum: number, maximum: number): number {
  return Math.round(clamp(finiteNumber(value), minimum, maximum));
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function finiteNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(3)));
}

export function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const normalized = (value ?? "").replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  const result = truncateGraphemes(normalized, maximum);
  return result.length === 0 ? fallback : result;
}

export function boundedUnit(value: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ");
  return normalized.length === 0 ? "" : truncateGraphemes(normalized, 32);
}

export function sameKey(left: UIKey, right: UIKey): boolean {
  return String(left) === String(right);
}
