import { onboardingDone, themeId } from "../../config/definitions.ts";
import type { SettingDefinition } from "../../config/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { Settings } from "../../config/settings.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import { createBundles, type Bundles } from "../extensions/bundles.ts";
import { profileFlow, startersOf, START_FLOW, type Flow } from "./flow.ts";
import { fill } from "../../text/template.ts";

export interface PageState {
  readonly open: boolean;
  /** Index into the steps taken when the flow opened. */
  readonly step: number;
  readonly steps: readonly string[];
  /** The theme in use when the flow opened; skipping restores it. */
  readonly original: string;
  readonly notice: string | undefined;
  /** The flow opened before onboarding was ever done: the blank starter choice offers an import. */
  readonly firstRun: boolean;
  /** What the starter, import and grants steps hold. */
  readonly flow: Flow;
}

export interface OnboardingPage {
  readonly state: Store<PageState>;
  /** The bundles step: the cards, the combined review and the install. */
  readonly bundles: Bundles;
  open(): void;
  /** Keep this step's choice and go on; the starter step makes its profile first and stays if that fails. */
  next(): Promise<void>;
  back(): void;
  /** Leave this step's choice undone (a previewed theme goes back) and go on. */
  skipStep(): void;
  skipAll(): void;
  /** Move through the themes, previewing each live. */
  moveTheme(delta: number): void;
  /** Preview this theme live (a click on its card). */
  selectTheme(id: string): void;
  themes(): string[];
  /** What the runtime lists changed (it finished attaching): the bundles step reads it again. */
  reloadBundles(): void;
  /** Run the step's button action; its refusal becomes the notice. */
  act(action: string): Promise<void>;
  /** The starters on offer, the blank choice first. */
  starters(): readonly string[];
  moveStarter(delta: number): void;
  /** Choose the starter at this index of `starters()` (a click on its card). */
  chooseStarter(at: number): void;
  setPath(text: string): void;
  /** Move the highlight through the files found for the import (above the first is the path field). */
  moveFound(delta: number): void;
  /** Pick the found file at `at`, or the highlighted one, for the preview. */
  togglePick(at?: number): void;
  /** Show or hide the exact rules on the permissions step. */
  toggleDetails(): void;
  previewImport(): Promise<void>;
  confirmImport(): Promise<void>;
  cancelImport(): void;
  confirmStarter(): Promise<void>;
}

/** The first-run flow's logic: steps, the live theme preview and writing `onboarding.done`. */
export function createOnboardingPage(deps: {
  readonly settings: Settings;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly config: () => SypiConfig;
  /** Every theme id, for when `onboarding.themes` lists none. */
  readonly themes: () => readonly string[];
  readonly admin: ProfileAdmin;
  /** What the bundles step reads, reviews and installs through. */
  readonly extensions: ExtensionsSource;
}): OnboardingPage {
  const { settings, app, actions } = deps;
  const state = createStore<PageState>({
    open: false,
    step: 0,
    steps: [],
    original: "",
    notice: undefined,
    firstRun: false,
    flow: START_FLOW,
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
  const starters = (): readonly string[] => startersOf(deps.config().onboarding.starters);
  const flow = profileFlow({
    admin: deps.admin,
    text: () => deps.config().onboarding.text,
    starters: () => startersOf(deps.config().onboarding.starters),
    get: () => state.get().flow,
    set: (change, notice) =>
      state.set((s) => ({
        ...s,
        flow: { ...s.flow, ...change },
        ...(notice === undefined ? {} : { notice: notice ?? undefined }),
      })),
  });
  const bundles = createBundles(deps.extensions, {
    confirmRemove: () => false,
  });
  /** The bundles step's Next: review what is chosen, install what was reviewed, then go on. */
  const bundlesNext = async (): Promise<{
    readonly stay: boolean;
    readonly notice?: string;
  }> => {
    const before = bundles.state.get();
    if (before.outcome !== undefined && before.outcome.failed.length > 0) return { stay: false };
    if (before.review !== undefined) {
      await bundles.installReviewed();
      const { outcome } = bundles.state.get();
      if (outcome === undefined || outcome.failed.length > 0) return { stay: true };
      const text = deps.config().onboarding.text["bundleInstalledNotice"] ?? "";
      return {
        stay: false,
        notice: fill(text, { done: outcome.done.length, total: outcome.total }),
      };
    }
    if (before.chosen.length === 0) return { stay: false };
    await bundles.reviewChosen();
    return { stay: bundles.state.get().review !== undefined };
  };
  const go = (to: number): void => {
    const { steps } = state.get();
    if (to >= steps.length) return close(true);
    patch({ step: Math.max(0, to), notice: undefined });
    if (steps[to] === "grants") void flow.readGrants();
    if (steps[to] === "import") void flow.scan();
    if (steps[to] === "bundles") void bundles.load();
  };

  return {
    state,
    bundles,
    themes,
    open() {
      const steps = deps.config().onboarding.steps;
      patch({
        open: steps.length > 0,
        step: 0,
        steps,
        original: app.get().themeId,
        notice: undefined,
        firstRun: !deps.config().onboarding.done,
        flow: START_FLOW,
      });
      bundles.clear();
      if (steps[0] === "import") void flow.scan();
      app.set((now) => {
        const { signedIn: _signedIn, modelChosen: _modelChosen, ...rest } = now;
        return rest;
      });
    },
    async next() {
      const s = state.get();
      const id = s.steps[s.step];
      if (id === "bundles") {
        const settled = await bundlesNext();
        if (settled.stay) return;
        bundles.clear();
        go(s.step + 1);
        if (settled.notice !== undefined) patch({ notice: settled.notice });
        return;
      }
      const started = id === "starter" ? await flow.start() : { ok: true };
      if (!started.ok) return;
      go(s.step + 1);
      if ("notice" in started) patch({ notice: started.notice });
    },
    back() {
      const s = state.get();
      if (s.steps[s.step] === "bundles" && bundles.state.get().review !== undefined)
        return bundles.cancelReview();
      go(s.step - 1);
    },
    skipStep() {
      const s = state.get();
      if (s.steps[s.step] === "theme" && app.get().themeId !== s.original) showTheme(s.original);
      if (s.steps[s.step] === "starter" && s.flow.created === undefined)
        patch({ flow: { ...s.flow, choice: 0 } });
      if (s.steps[s.step] === "bundles") bundles.clear();
      go(s.step + 1);
    },
    reloadBundles() {
      const { open, steps, step } = state.get();
      if (open && steps[step] === "bundles") void bundles.load();
    },
    skipAll: () => close(false),
    moveTheme(delta) {
      const all = themes();
      const at = all.indexOf(app.get().themeId);
      const next = all[Math.max(0, Math.min(all.length - 1, (at < 0 ? 0 : at) + delta))];
      if (next !== undefined) showTheme(next);
    },
    starters,
    moveStarter: (delta) => flow.move(delta),
    chooseStarter: (at) => flow.move(at - state.get().flow.choice),
    selectTheme: showTheme,
    setPath: (text) => flow.setPath(text),
    moveFound: (delta) => flow.moveCursor(delta),
    togglePick: (at) => flow.togglePick(at),
    toggleDetails: () => flow.toggleDetails(),
    previewImport: () => flow.preview(),
    confirmImport: () => flow.confirmImport(),
    cancelImport: () => flow.cancelImport(),
    confirmStarter: () => flow.confirmStarter(),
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
