import type { CatalogueComponent } from "../component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { mergeLayout, withRelationships, withRole } from "../component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Text } from "../controls.ts";
import { boundedColumns, NARROW_COLUMNS } from "./shell-policy.ts";
import { withResponsiveColumns } from "../responsive.ts";

export interface ChartPoint {
  readonly id: UIKey;
  readonly label: string;
  readonly value: number;
  readonly description?: string;
}

export interface ChartProps extends UICommonProps {
  readonly points: readonly ChartPoint[];
  readonly label?: string;
  readonly columns?: number;
  readonly width?: number;
  readonly maxValue?: number;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly showValues?: boolean;
}

/** A text-first bar chart that switches to a linear value summary when narrow. */
export const Chart: CatalogueComponent<ChartProps> = (props: ChartProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Chart(resolvedProps));
  }
  const {
    children,
    points,
    label = "chart",
    columns,
    width = 24,
    maxValue,
    valueSuffix = "",
    emptyLabel = "no data",
    showValues = true,
    ...rest
  } = props;
  const safeColumns = boundedColumns(columns);
  const normalized = points.map((point) => ({ ...point, value: finiteValue(point.value) }));
  const observedMax = normalized.reduce((maximum, point) => Math.max(maximum, point.value), 0);
  const scale = Math.max(1, finiteValue(maxValue ?? observedMax));
  const compact = safeColumns < NARROW_COLUMNS;
  const barWidth = chartBarWidth(safeColumns, width);
  const rows =
    normalized.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : normalized.map((point, index) =>
          chartPoint(point, {
            compact,
            barWidth,
            scale,
            valueSuffix,
            showValues,
            ownerId: rest.id,
            index,
          }),
        );
  const summary =
    normalized.length === 0
      ? emptyLabel
      : normalized
          .map((point) => `${point.label}: ${formatValue(point.value, valueSuffix)}`)
          .join(", ");
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: chartSemantics(
        rest.semantics,
        label,
        summary,
        normalized
          .map((point, index) => scopedNodeId(rest.id, "chart-point", point.id, index))
          .filter((id): id is NonNullable<typeof id> => id !== undefined),
      ),
    }),
  );
};

interface ChartPointRenderOptions {
  readonly compact: boolean;
  readonly barWidth: number;
  readonly scale: number;
  readonly valueSuffix: string;
  readonly showValues: boolean;
  readonly ownerId: UIKey | undefined;
  readonly index: number;
}

function chartPoint(point: ChartPoint, options: ChartPointRenderOptions): UIElement {
  const value = formatValue(point.value, options.valueSuffix);
  const line = options.compact
    ? `${point.label}${options.showValues ? `: ${value}` : ""}`
    : `${truncate(point.label, 16).padEnd(16, " ")} ${bar(point.value, options.scale, options.barWidth)}${options.showValues ? ` ${value}` : ""}`;
  return scopedView(
    cleanProps({
      label: point.label,
      children: Text({ text: line }),
      style: { layout: { direction: "row", overflow: "clip" } },
      semantics: withRole(
        withRelationships(
          {
            name: point.label,
            value,
            ...(point.description === undefined ? {} : { description: point.description }),
          },
          options.ownerId === undefined ? [] : [options.ownerId],
        ),
        "listitem",
        point.label,
      ),
    }),
    options.ownerId,
    "chart-point",
    point.id,
    options.index,
  );
}

function bar(value: number, scale: number, width: number): string {
  const ratio = Math.max(0, Math.min(1, value / scale));
  const count = Math.round(ratio * width);
  return "#".repeat(count).padEnd(width, ".");
}

function chartBarWidth(columns: number, requested: number): number {
  const safe = boundedCount(requested);
  if (columns >= NARROW_COLUMNS) return Math.min(128, safe);
  return Math.max(1, Math.min(safe, Math.floor(Math.max(1, columns - 8) / 2)));
}

function formatValue(value: number, suffix: string): string {
  return `${String(value)}${suffix}`;
}

function finiteValue(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function truncate(value: string, length: number): string {
  if (value.length <= length) return value;
  if (length <= 1) return value.slice(0, length);
  return `${value.slice(0, length - 1)}…`;
}

function chartSemantics(
  source: UISemantics | undefined,
  label: string,
  summary: string,
  pointIds: readonly UIKey[],
): UISemantics {
  return {
    ...source,
    role: "chart",
    name: source?.name ?? label,
    value: source?.value ?? summary,
    relationships: appendRelationships(source?.relationships, pointIds),
  };
}

function appendRelationships(
  source: readonly UIKey[] | undefined,
  targets: readonly UIKey[],
): readonly UIKey[] {
  const relationships = [...(source ?? [])];
  for (const target of targets) {
    if (!relationships.some((candidate) => String(candidate) === String(target))) {
      relationships.push(target);
    }
  }
  return relationships;
}

function boundedCount(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(2_048, Math.max(1, value)) : 1;
}
