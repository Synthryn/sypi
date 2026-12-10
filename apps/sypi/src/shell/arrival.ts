import { useState } from "react";
import type { UiMode } from "../slots/registry.ts";
import type { AppStore } from "../state/app-state.ts";
import { useEnvironment } from "../theme/context.tsx";
import { useMotion } from "../ui/motion.ts";
import { conversationOpacity } from "./stage.ts";

/** The presentation each app last drew; the store outlives the remount a mode switch makes. */
const lastMode = new WeakMap<AppStore, UiMode>();

/**
 * The style that fades a presentation in over the standard duration (220 ms by default) when the
 * user switched to it from the other one; the first screen of a run and reduced motion show at once.
 */
export function useArrival(app: AppStore, mode: UiMode): { readonly opacity?: number } {
  const { graphics } = useEnvironment();
  const [switched] = useState(() => {
    const before = lastMode.get(app);
    lastMode.set(app, mode);
    return before !== undefined && before !== mode;
  });
  const opacity = useMotion(1, "standard", "out", switched ? 0 : 1);
  return opacity === 1 ? {} : { opacity: conversationOpacity(opacity, graphics) };
}
