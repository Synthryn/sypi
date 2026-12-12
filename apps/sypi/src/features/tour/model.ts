import type { ActionRegistry } from "../../actions/registry.ts";
import { shippedCatalog } from "../../actions/defaults.ts";
import { sendableKeys } from "../../actions/legacy-keys.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { tourDone, type TourConfig } from "../../config/domains/tour.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";

type StepId = TourConfig["steps"][number];

export interface TourState {
  readonly open: boolean;
  readonly step: number;
  /** The steps taken when the tour opened. */
  readonly steps: readonly StepId[];
}

export interface Tour {
  readonly state: Store<TourState>;
  open(): void;
  next(): void;
  back(): void;
  /** Leave the tour; it counts as seen either way. */
  close(): void;
}

export const TOUR_RUN = "tour.run";

/** The tour's logic: which callout shows, and writing `tour.done` when it ends. */
export function createTour(deps: {
  readonly settings: Settings;
  readonly config: () => SypiConfig;
}): Tour {
  const state = createStore<TourState>({ open: false, step: 0, steps: [] });
  const close = (): void => {
    if (!state.get().open) return;
    if (!deps.settings.set(tourDone, true, "global").ok) deps.settings.set(tourDone, true, "live");
    state.set((s) => ({ ...s, open: false }));
  };
  return {
    state,
    open() {
      const { steps } = deps.config().tour;
      state.set({ open: steps.length > 0, step: 0, steps });
    },
    next() {
      const { step, steps } = state.get();
      if (step + 1 >= steps.length) close();
      else state.set((s) => ({ ...s, step: step + 1 }));
    },
    back: () => state.set((s) => ({ ...s, step: Math.max(0, s.step - 1) })),
    close,
  };
}

/**
 * What names an action to the reader: its first key the terminal can send (`enhanced` once
 * enhanced key reporting is on), else its slash command, else its title.
 */
export function actionLabel(
  config: SypiConfig,
  actions: ActionRegistry,
  id: string,
  enhanced: boolean,
): string {
  const shipped = shippedCatalog(config).actions.find((action) => action.id === id);
  const spec = actions.get(id);
  const key =
    sendableKeys(shipped?.keys ?? [], enhanced)[0] ?? sendableKeys(spec?.keys ?? [], enhanced)[0];
  if (key !== undefined) return key;
  const slash = shipped?.slash[0] ?? spec?.slash?.[0];
  return slash === undefined ? (shipped?.title ?? spec?.title ?? id) : `/${slash}`;
}

/** `{action.id}` in a text becomes that action's label. */
export function fillActions(text: string, label: (id: string) => string): string {
  return text.replace(/\{([a-z][A-Za-z0-9.-]*)\}/gu, (_all, id: string) => label(id));
}

/** The tip to show: one a day, one a launch (`seed` in [0, 1)), or the first. */
export function tipIndex(
  mode: TourConfig["tipMode"],
  count: number,
  now: number,
  seed: number,
): number {
  if (count === 0 || mode === "first") return 0;
  return mode === "daily" ? Math.floor(now / 86_400_000) % count : Math.floor(seed * count);
}
