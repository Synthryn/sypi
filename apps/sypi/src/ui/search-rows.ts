import { useRenderContext } from "@synthryn/sytui";
import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";

/**
 * Rows a search field takes: on pixels the ring is a hairline, a cell ring takes a row each side,
 * and a short window drops the ring so that the results keep those rows.
 */
export function useSearchRows(): 1 | 2 | 3 {
  const { rows } = useRenderContext().viewport;
  const graphics = useGraphics();
  const { config } = useEnvironment();
  return rows < config.responsive.compactBelowRows ? 1 : graphics ? 2 : 3;
}

/** The `ControlHeight` of buttons that stand beside a search field, so that both edges meet. */
export function useSearchControlHeight(): "double" | "compact" | undefined {
  const rows = useSearchRows();
  return rows === 2 ? "double" : rows === 1 ? "compact" : undefined;
}

/** The height class of a one-line search or find field: {@link useSearchRows} rows. */
export function useSearchHeight(): "h-[2rem]" | "h-[3rem]" {
  return useGraphics() ? "h-[2rem]" : "h-[3rem]";
}
