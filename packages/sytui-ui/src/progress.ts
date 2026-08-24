import type { CatalogueComponent } from "./component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
} from "@sytui/jsx";
import { fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_PROGRESS_WIDTH = 32;
export const MAX_PROGRESS_WIDTH = 128;
export const MAX_PROGRESS_LABEL_LENGTH = 4_096;
export const MAX_PROGRESS_DESCRIPTION_LENGTH = 4_096;

export interface ProgressProps extends UICommonProps {
  /** Current amount completed. Values outside the range are clamped. */
  readonly value: number;
  /** Total amount represented by the track. Defaults to one hundred. */
  readonly max?: number;
  readonly label?: string;
  /** Terminal width used to choose the compact track variant. */
  readonly columns?: number;
  /** Maximum cells used by the track before the percentage suffix. */
  readonly width?: number;
  readonly showValue?: boolean;
}

/** A bounded text-first progress surface with a progressbar semantic role. */
export const Progress: CatalogueComponent<ProgressProps> = (props: ProgressProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Progress(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    value,
    max = 100,
    label: sourceLabel = "progress",
    columns,
    width = DEFAULT_PROGRESS_WIDTH,
    showValue = true,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PROGRESS_LABEL_LENGTH, "progress");
  const safeMax = positiveNumber(max);
  const safeValue = clamp(finiteNumber(value), 0, safeMax);
  const ratio = safeValue / safeMax;
  const percentage = Math.round(ratio * 100);
  const safeColumns = boundedColumns(columns);
  const compact = responsiveMode(safeColumns) === "narrow";
  const barWidth = trackWidth(safeColumns, width, compact, showValue);
  const valueLabel = `${String(percentage)}%`;
  const track = renderTrack(ratio, barWidth, compact, showValue, valueLabel);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? Text({ text: track }) : [Text({ text: track }), children],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-status"] : undefined,
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: progressSemantics(rest.semantics, label, valueLabel, safeValue, safeMax),
    }),
  );
};

function renderTrack(
  ratio: number,
  width: number,
  compact: boolean,
  showValue: boolean,
  valueLabel: string,
): string {
  const filled = Math.round(ratio * width);
  const track = "#".repeat(filled).padEnd(width, ".");
  if (compact || !showValue) return track;
  return `${track} ${valueLabel}`;
}

function trackWidth(
  columns: number,
  requested: number,
  compact: boolean,
  showValue: boolean,
): number {
  const safeRequested = boundedWidth(requested);
  if (!compact) return Math.max(1, Math.min(safeRequested, columns - (showValue ? 6 : 1)));
  return Math.max(1, Math.min(safeRequested, columns));
}

function progressSemantics(
  source: UISemantics | undefined,
  label: string,
  valueLabel: string,
  value: number,
  max: number,
): UISemantics {
  return {
    ...source,
    role: "progressbar",
    name: boundedText(source?.name, MAX_PROGRESS_LABEL_LENGTH, label),
    value: boundedText(source?.value, MAX_PROGRESS_LABEL_LENGTH, valueLabel),
    description: boundedText(
      source?.description,
      MAX_PROGRESS_DESCRIPTION_LENGTH,
      `${formatNumber(value)} of ${formatNumber(max)}`,
    ),
  };
}

function boundedWidth(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_PROGRESS_WIDTH;
  return Math.max(1, Math.min(MAX_PROGRESS_WIDTH, value));
}

function finiteNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function positiveNumber(value: number): number {
  const safe = finiteNumber(value);
  return safe > 0 ? safe : 1;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(3)));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined || value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const bounded = source.slice(0, maximum);
  return isLeadingSurrogate(bounded.charCodeAt(bounded.length - 1))
    ? bounded.slice(0, -1)
    : bounded;
}

function isLeadingSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
