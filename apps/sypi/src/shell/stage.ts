import { useSyncExternalStore } from "react";
import { useSlots } from "../slots/slot.tsx";
import type { AppStore, Stage } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";

/** Share of the motion the artwork's fade-out takes, from its start. */
const OUT = 0.6;
/** Share of the motion before the conversation starts to fade in. */
const IN = 0.35;

/**
 * Rows under the composer when a docked Sessions sidebar already lists the sessions: the landing is
 * art, composer and one hint line, with no dashboard to give room to.
 */
const CALM_BELOW_ROWS = 2;

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

export interface StageLayout {
  /** Rows of window left under the composer. */
  readonly belowRows: number;
  /** Widest the composer is, in columns. */
  readonly composerWidth: number;
  /** Opacity of the artwork and of the conversation, 0-1. */
  readonly artOpacity: number;
  readonly conversationOpacity: number;
}

/**
 * Where everything stands at `stage.progress` in a window of `columns` x `rows`: the space under
 * the composer closes and the composer widens to the window as it glides down, the artwork is gone
 * by the time the move is two thirds through and the conversation arrives over the rest of it.
 */
export function stageLayout(
  stage: Stage,
  columns: number,
  rows: number,
  calm = false,
): StageLayout {
  const p = clamp(stage.progress);
  return {
    belowRows: Math.round((1 - p) * (calm ? CALM_BELOW_ROWS : rows * (stage.belowShare / 100))),
    composerWidth: Math.round(stage.composerWidth + (columns - stage.composerWidth) * p),
    artOpacity: clamp(1 - p / OUT),
    conversationOpacity: clamp((p - IN) / (1 - IN)),
  };
}

/**
 * What opacity the conversation is drawn at. Cells blend towards the background, so there it fades.
 * Pixel text cannot be dimmed in place (a dimmed subtree is drawn in cells for as long as it is
 * dimmed, which swaps the typeface), so on a graphics terminal the conversation is hidden until the
 * motion is half way through its fade and then shown whole.
 */
export const conversationOpacity = (opacity: number, graphics: boolean): number =>
  graphics ? (opacity >= 0.5 ? 1 : 0) : opacity;

/**
 * The landing's stage while the shell draws it: the conversation and its composer are the ones in
 * place (a page that replaces the transcript or takes the composer away, such as Settings, shows as
 * it always did), and neither focus mode nor a full-screen pane is in the way.
 */
export function useStaged(app: AppStore): Stage | undefined {
  const slots = useSlots();
  const stage = useStore(app, (state) =>
    state.focus === true || state.paneFullscreen === true ? undefined : state.stage,
  );
  const intact = useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () =>
      slots.resolve("transcript").some((item) => item.kind === "default") &&
      slots.resolve("composer").length > 0,
  );
  return intact ? stage : undefined;
}
