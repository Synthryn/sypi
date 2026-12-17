import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { Slot } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";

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
  const { rows } = useRenderContext().viewport;
  const { hero } = config;
  const room = Math.min(hero.maxRows + 1, rows - RESERVED_ROWS);
  const art = hero.art !== "none" && room > hero.minRows;
  return (
    <div className="flex flex-col flex-1 min-h-0 items-center justify-center">
      {art && (
        <div className="flex flex-col w-full shrink-0 pb-row-1" style={{ height: `${room}rem` }}>
          <Slot id="hero" props={{ opacity: 1, cells: true }} />
        </div>
      )}
      <div className="flex flex-col w-full" style={{ maxWidth: `${hero.composerWidth + 2}ch` }}>
        {children}
      </div>
    </div>
  );
}
