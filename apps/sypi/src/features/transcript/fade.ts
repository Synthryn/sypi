import { useEnvironment } from "../../theme/context.tsx";
import { useMotion } from "../../ui/motion.ts";

/** Opacity steps in a fade: text dims in whole shades, so finer steps would only redraw. */
const SHADES = 4;

/**
 * The style of a message that fades in when it arrives while the feed is open: from a quarter to
 * full. Nothing on a pixel-text terminal (it cannot be dimmed without changing typeface), under
 * reduced motion, or with the setting off.
 */
export function useFadeIn(fresh: boolean): { readonly opacity: number } | Record<string, never> {
  const { config, graphics } = useEnvironment();
  const on = fresh && config.progress.messageFade && !config.progress.reduceMotion && !graphics;
  const level = useMotion(1, "micro", "out", on ? 0.25 : 1);
  return level < 1 ? { opacity: Math.round(level * SHADES) / SHADES } : {};
}
