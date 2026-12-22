import { createContext, type ReactElement, type ReactNode } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { runRows } from "./run-rows.ts";

/**
 * How many equal-width cells share the row a button fills (0: it keeps its own width). A button
 * that fills its cell stretches; with one other button at most beside it, it has room for words.
 */
export const FillButtons = createContext(0);

/** The id of the view's one primary button; every other button is secondary. */
export const PrimaryButton = createContext<string | undefined>(undefined);

/** Columns of the window a panel's frame, page padding and card padding take beside its content. */
const PANEL_CHROME = 8;

/**
 * A run of a package's buttons: one row where they fit, else even rows of equal-width buttons (the
 * tabs of a narrow panel are two by two, never three and a lone fourth). `sizes` are the columns
 * each button's words and icon take; the kit button adds its own padding.
 */
export function ButtonRun({
  sizes,
  children,
}: {
  readonly sizes: readonly number[];
  readonly children: readonly ReactNode[];
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { touch } = useMetrics();
  const { columns } = useRenderContext().viewport;
  const { gap } = theme.spacing[config.density];
  const padding = touch ? 4 : 2;
  const rows = runRows(
    sizes.map((size) => size + padding),
    columns - PANEL_CHROME,
    1,
  );
  // On a phone every run is equal cells, even one that fits a row: ragged widths read as a mistake.
  if (rows.length === 1 && !(touch && children.length > 1))
    return <div className={`flex flex-row flex-wrap items-center ${gap}`}>{children}</div>;
  let at = 0;
  return (
    <div className={`flex flex-col ${gap}`}>
      {rows.map((count) => {
        const first = at;
        at += count;
        return (
          <div key={first} className={`flex flex-row ${gap}`}>
            {children.slice(first, at).map((child, index) => (
              <div key={first + index} className="flex flex-col flex-1 min-w-0">
                <FillButtons.Provider value={count}>{child}</FillButtons.Provider>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
