import { useRenderContext } from "@synthryn/sytui";
import { useGraphics } from "../shell/graphics.tsx";

/**
 * Rows a search field takes: on pixels the ring is a hairline, a cell ring takes a row each side,
 * and a short cell window drops the ring so that the results keep those rows.
 */
export function useSearchRows(): 1 | 2 | 3 {
  const { rows } = useRenderContext().viewport;
  const graphics = useGraphics();
  return graphics ? 2 : rows < 16 ? 1 : 3;
}

/** The height class of a one-line search or find field: {@link useSearchRows} rows. */
export function useSearchHeight(): "h-[2rem]" | "h-[3rem]" {
  return useGraphics() ? "h-[2rem]" : "h-[3rem]";
}
