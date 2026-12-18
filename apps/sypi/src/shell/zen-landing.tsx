import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { Slot } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { px } from "../ui/space.ts";

/** Rows the landing keeps for the composer, its hint, the status line and the gaps around the artwork. */
const RESERVED_ROWS = 11;

/**
 * Whether Zen draws its landing: the artwork over a centred composer filling the window, while the
 * conversation is empty and no panel is open over it. Read by the shell and the welcome that gives way to it.
 */
export function useZenLanding(app: AppStore): boolean {
  const resting = useStore(app, (s) => s.stage?.progress === 0);
  const panel = useStore(app, (s) => s.panelOpen === true);
  return resting && !panel;
}

/** The landing's room: the artwork above the composer, the pair centred in the window. */
export function ZenLanding({ children }: { readonly children: ReactNode }): ReactElement {
  const { config } = useEnvironment();
  const { rows, columns } = useRenderContext().viewport;
  const { hero } = config;
  const wanted = Math.min(hero.maxRows, rows - RESERVED_ROWS);
  const art = hero.art !== "none" && wanted >= hero.minRows;
  return (
    <div className="flex flex-col flex-1 min-h-0 items-center justify-center">
      {art && (
        // The artwork's rows, then the blank row the drawing ends on and the gap under it; three cells in from each edge; the art is scaled to fit, never cropped.
        <div
          className={`flex flex-col w-full shrink-0 pb-row-2 ${px(3)}`}
          style={{ height: `${wanted + 1}rem` }}
        >
          <Slot id="hero" props={{ opacity: 1, cells: true, fit: true }} />
        </div>
      )}
      <div
        className="flex flex-col w-full"
        style={{ maxWidth: `${Math.min(hero.composerWidth, columns - 4) + 2}ch` }}
      >
        {children}
      </div>
    </div>
  );
}
