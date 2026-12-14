import type { ReactElement, ReactNode } from "react";
import { Chart, type ChartMode } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Grid } from "./layout.tsx";
import { Rounded } from "./rounded.tsx";
import { gap, gapY, px, py } from "./space.ts";
import { TONE_TEXT, type Tone } from "./tone.ts";

export interface KeyValueProps {
  readonly rows: readonly (readonly [string, ReactNode])[];
  /** Width of the label column in terminal cells (`ch`, default 14). */
  readonly keyWidth?: number;
  readonly className?: string;
  readonly testId?: string;
}

/** Aligned label/value rows with quiet labels and truncating values. */
export function KeyValue({
  rows,
  keyWidth = 14,
  className = "",
  testId,
}: KeyValueProps): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${gapY(0)} ${className}`}
    >
      {rows.map(([label, value]) => (
        <div key={label} className={`flex flex-row items-start ${gap(2)}`}>
          <span
            style={{ width: `${keyWidth}ch` }}
            className={`shrink-0 truncate ${theme.typography.footnote}`}
          >
            {label}
          </span>
          <div className={`min-w-0 flex-1 truncate ${theme.typography.body} text-ink`}>{value}</div>
        </div>
      ))}
    </div>
  );
}

export interface StatProps {
  readonly label: string;
  readonly value: ReactNode;
  readonly sub?: ReactNode;
  readonly tone?: Tone;
  readonly className?: string;
  readonly testId?: string;
}

/** Headline metric tile with quiet label, prominent value, and optional secondary detail. */
export function Stat({ label, value, sub, tone, className = "", testId }: StatProps): ReactElement {
  const { theme } = useEnvironment();
  return (
    <Rounded
      {...(testId === undefined ? {} : { "data-testid": testId })}
      fill="bg-surface"
      radius="rounded-card"
      outline="border-hair"
      pad={`${px(2)} ${py(1)}`}
      cellPad={px(1)}
      className={`flex flex-col min-w-0 ${className}`}
    >
      <span className={`truncate ${theme.typography.caption}`}>{label}</span>
      <span
        className={`truncate ${theme.typography.title} ${theme.typography.strong} ${
          tone === undefined ? "text-ink" : TONE_TEXT[tone]
        }`}
      >
        {value}
      </span>
      {sub === undefined ? null : (
        <span className={`truncate ${theme.typography.caption}`}>{sub}</span>
      )}
    </Rounded>
  );
}

export interface StatsProps {
  readonly items?: readonly StatProps[];
  readonly columns?: number;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/** Multi-column grid of `Stat` tiles. */
export function Stats({
  items,
  columns,
  className = "",
  testId,
  children,
}: StatsProps): ReactElement {
  const cols = columns ?? Math.max(1, Math.min(4, items?.length ?? 3));
  return (
    <Grid
      columns={cols}
      gapX={2}
      gapY={1}
      className={className}
      {...(testId === undefined ? {} : { testId })}
    >
      {children}
      {items?.map((item) => (
        <Stat key={item.label} {...item} />
      ))}
    </Grid>
  );
}

export interface BarChartProps {
  readonly data: readonly number[];
  readonly labels?: readonly string[];
  /** Plot width in terminal cells (default 40). */
  readonly width?: number;
  /** Plot height in terminal rows (default 6). */
  readonly height?: number;
  readonly tone?: Tone;
  readonly mode?: ChartMode;
  readonly label?: string;
  readonly showValues?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

/** Bar chart wrapping SyTUI's native `Chart` with theme tone and ASCII/Unicode profile support. */
export function BarChart({
  data,
  labels,
  width = 40,
  height = 6,
  tone = "accent",
  mode = "blocks",
  label = "Bar chart",
  showValues = true,
  className = "",
  testId,
}: BarChartProps): ReactElement {
  const { config } = useEnvironment();
  const points = data.map((value, index) => ({
    label: labels?.[index] ?? String(index + 1),
    value,
  }));
  return (
    <Chart
      points={points}
      label={label}
      width={width}
      height={height}
      mode={mode}
      showValues={showValues}
      unicodeProfile={config.appearance.ascii ? "ascii" : "unicode"}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={({ defaultClassName }) =>
        `${defaultClassName ?? ""} ${TONE_TEXT[tone]} ${className}`
      }
    />
  );
}
