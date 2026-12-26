import { useEnvironment } from "../theme/context.tsx";
import { useGraphics } from "./graphics.tsx";

/** Whether text is drawn in the bundled sans face: asked for, on a route that paints pixels. */
export function useProportionalText(): boolean {
  const graphics = useGraphics();
  const { textFont } = useEnvironment().config.environment;
  return graphics && textFont === "proportional";
}
