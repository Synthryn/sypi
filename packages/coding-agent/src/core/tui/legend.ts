import { type LineBuilder, type ManagedComponent, tuiComponent } from "./component.ts";
import type { Binding } from "./list-surface-event.ts";
import { legendText } from "./list-surface-legend.ts";
import { truncateToWidth, visibleWidth } from "./width.ts";

export type LegendStyle = (text: string) => string;

export interface LegendOptions {
  readonly bindings: readonly Binding[];
  readonly style?: LegendStyle;
}

export interface LegendComponentOptions extends LegendOptions {
  readonly stateKey?: () => string;
}

function columnsFor(width: number): number {
  return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
}

function dismissalKeyHint(bindings: readonly Binding[], width: number): string | undefined {
  const hint = bindings.find((binding) => binding.capability === "dismiss")?.keyHint;
  if (hint === undefined) return undefined;
  return hint
    .split("/")
    .filter((part) => part !== "" && visibleWidth(part) <= width)
    .toSorted((left, right) => visibleWidth(right) - visibleWidth(left))[0];
}

/** Render the binding-derived legend at an explicit terminal width. */
export function legendLine(
  bindings: readonly Binding[],
  width: number,
  style?: LegendStyle,
): string {
  const columns = columnsFor(width);
  if (columns === 0) return "";
  const policyText = legendText(bindings, columns);
  const text = policyText.includes("…")
    ? (dismissalKeyHint(bindings, columns) ?? policyText)
    : policyText;
  if (text === "") return "";
  const rendered = style?.(text) ?? text;
  return visibleWidth(rendered) <= columns ? rendered : truncateToWidth(rendered, columns, "");
}

/** Build a responsive one-line legend suitable for panels and modal footers. */
export function legend(options: LegendOptions): LineBuilder {
  return (width) => {
    const line = legendLine(options.bindings, width, options.style);
    return line === "" ? [] : [line];
  };
}

/** Adapt a responsive legend to the shared cached component lifecycle. */
export function legendComponent(options: LegendComponentOptions): ManagedComponent {
  return tuiComponent({
    render: legend(options),
    ...(options.stateKey === undefined ? {} : { stateKey: options.stateKey }),
  });
}
