import type { RenderContext } from "@synthryn/sypi-tui";
import type { SessionMode } from "../../session-mode.ts";
import type { HudAction, HudActionRegion } from "./hud-render.ts";

export interface StatuslineLiveHookOptions {
  readonly onActivate?: (action: HudAction) => void;
  readonly readSessionMode?: () => SessionMode;
}

/** Publish click-only regions from the same spans that produced the visible HUD. */
export function publishHudActionRegions(
  context: RenderContext | undefined,
  regions: readonly HudActionRegion[],
  onActivate: StatuslineLiveHookOptions["onActivate"],
): void {
  regions.forEach((region, index) => {
    context?.publish({
      id: `statusline-${region.action}-${index}`,
      column: region.column,
      row: region.row,
      width: region.width,
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => {
        if (intent.kind === "activate" && intent.copyMode !== true) onActivate?.(region.action);
      },
    });
  });
}
