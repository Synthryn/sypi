import { onboardingDone, themeId } from "../../config/definitions.ts";
import type { SettingDefinition } from "../../config/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { Settings } from "../../config/settings.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import { createStore, type Store } from "../../state/store.ts";

export interface PageState {
  readonly open: boolean;
  /** Index into the steps taken when the flow opened. */
  readonly step: number;
  readonly steps: readonly string[];
  /** The theme in use when the flow opened; skipping restores it. */
  readonly original: string;
  readonly notice: string | undefined;
}

export interface OnboardingPage {
  readonly state: Store<PageState>;
  open(): void;
  next(): void;
  back(): void;
  /** Leave this step's choice undone (a previewed theme goes back) and go on. */
  skipStep(): void;
  skipAll(): void;
  /** Move through the themes, previewing each live. */
  moveTheme(delta: number): void;
  themes(): string[];
  /** Run the step's button action; its refusal becomes the notice. */
  act(action: string): Promise<void>;
}

/** The first-run flow's logic: steps, the live theme preview and writing `onboarding.done`. */
export function createOnboardingPage(deps: {
  readonly settings: Settings;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly config: () => SypiConfig;
  /** Every theme id, for when `onboarding.themes` lists none. */
  readonly themes: () => readonly string[];
}): OnboardingPage {
  const { settings, app, actions } = deps;
  const state = createStore<PageState>({
    open: false,
    step: 0,
    steps: [],
    original: "",
    notice: undefined,
  });
  const patch = (changes: Partial<PageState>): void => state.set((s) => ({ ...s, ...changes }));
  const themes = (): string[] => {
    const chosen = deps.config().onboarding.themes;
    return chosen.length > 0 ? [...chosen] : [...deps.themes()];
  };
  const showTheme = (id: string): void => void actions.run("theme.set", id);
  const write = <T>(definition: SettingDefinition<T>, value: T): void => {
    if (!settings.set(definition, value, "global").ok) settings.set(definition, value, "live");
  };
  const close = (keepTheme: boolean): void => {
    const { original } = state.get();
    const chosen = app.get().themeId;
    if (keepTheme && chosen !== original) write(themeId, chosen);
    else if (!keepTheme && chosen !== original) showTheme(original);
    write(onboardingDone, true);
    patch({ open: false, notice: undefined });
  };
  const go = (to: number): void => {
    const { steps } = state.get();
    if (to >= steps.length) close(true);
    else patch({ step: Math.max(0, to), notice: undefined });
  };

  return {
    state,
    themes,
    open() {
      const steps = deps.config().onboarding.steps;
      patch({
        open: steps.length > 0,
        step: 0,
        steps,
        original: app.get().themeId,
        notice: undefined,
      });
    },
    next: () => go(state.get().step + 1),
    back: () => go(state.get().step - 1),
    skipStep() {
      const s = state.get();
      if (s.steps[s.step] === "theme" && app.get().themeId !== s.original) showTheme(s.original);
      go(s.step + 1);
    },
    skipAll: () => close(false),
    moveTheme(delta) {
      const all = themes();
      const at = all.indexOf(app.get().themeId);
      const next = all[Math.max(0, Math.min(all.length - 1, (at < 0 ? 0 : at) + delta))];
      if (next !== undefined) showTheme(next);
    },
    async act(action) {
      if (actions.get(action) === undefined) {
        patch({ notice: deps.config().onboarding.text["unavailable"] });
        return;
      }
      const result = await actions.run(action);
      patch({ notice: result.ok ? undefined : result.reason });
    },
  };
}
