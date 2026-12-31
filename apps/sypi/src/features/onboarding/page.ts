import { onboardingDone, themeId } from "../../config/definitions.ts";
import { keyGroups, type KeyGroup } from "./key-groups.ts";
import { TOUR_RUN } from "../tour/model.ts";
import type { SettingDefinition } from "../../config/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { Settings } from "../../config/settings.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ModelsSource, ProviderEntry } from "../../runtime/models.ts";
import { hasAccount, signInProviders } from "./provider-list.tsx";
import { createBundles, firstRunBundles, type Bundles } from "../extensions/bundles.ts";
import { profileFlow, startersOf, START_FLOW, type Flow } from "./flow.ts";
import { fill } from "../../text/template.ts";
import { createToolSwitches, type ToolSwitches } from "../grants/tool-switches.ts";
import { themePosition } from "./theme-position.ts";
import { flipSwitch, permSwitches, type PermSwitches } from "./perm-switches.ts";
import { permRows, type PermRow } from "./permission-lines.ts";
import { modelSources, modelsSources } from "../../config/domains/models-catalogs.ts";
import {
  DEFAULT_MODEL_SOURCES,
  RECOMMENDED_MODEL_SOURCES,
} from "../../../../../packages/runtime/src/providers/_catalogs/types.ts";

export interface ThemeChoice {
  readonly id: string;
  readonly name: string;
  readonly scheme: "dark" | "light";
}

interface PageState {
  readonly open: boolean;
  readonly step: number;
  /** Steps the person passed with Skip; the rail does not tick them. */
  readonly skipped: readonly string[];
  /** A provider account exists; read on leaving the provider step and on the last one. */
  readonly connected?: boolean | undefined;
  readonly steps: readonly string[];
  /** The theme in use when the flow opened; skipping restores it. */
  readonly original: string;
  readonly notice: string | undefined;
  /** The flow opened before onboarding was ever done: the blank starter choice offers an import. */
  readonly firstRun: boolean;
  /** What the starter, import and grants steps hold. */
  readonly flow: Flow;
  /** A runtime call the flow waits on is out: its button shows it, and a second press does nothing. */
  readonly busy: boolean;
  readonly switches: PermSwitches;
}

export interface OnboardingPage {
  readonly state: Store<PageState>;
  /** The bundles step: the cards, the combined review and the install. */
  readonly bundles: Bundles;
  /** The tools offered to the agent, switched under "Customize" on the permissions step. */
  readonly tools: ToolSwitches;
  open(): void;
  /** Jump to a completed step (0..current step) from the desktop step rail. */
  goTo(index: number): void;
  /** Keep this step's choice and go on; the starter step makes its profile first and stays if that fails. */
  next(): Promise<void>;
  /** Install the bundles that were reviewed and go on; what failed is listed and the step stays. */
  installBundles(): Promise<void>;
  back(): void;
  /** Leave this step's choice undone (a previewed theme goes back) and go on. */
  skipStep(): void;
  tour(): void;
  skipAll(): void;
  /** Moves up or down the theme's column, previewing each theme live. */
  moveTheme(delta: number): void;
  /** Moves to the other theme column on the same row, or returns false at the edge. */
  crossTheme(direction: 1 | -1): boolean;
  selectTheme(id: string): void;
  /** The themes on offer: dark column, then light column. */
  themeColumns(): readonly [readonly ThemeChoice[], readonly ThemeChoice[]];
  /** Key basics groups read from the live keymap. */
  keyGroups(): readonly KeyGroup[];
  reloadBundles(): void;
  /** Run the step's button action; its refusal becomes the notice. */
  act(action: string, argument?: string): Promise<void>;
  providers(): Promise<readonly ProviderEntry[]>;
  /** The starters on offer, blank choice first. */
  starters(): readonly string[];
  moveStarter(delta: number): void;
  chooseStarter(at: number): void;
  moveFound(delta: number): void;
  togglePick(at?: number): void;
  openRow(at?: number): boolean;
  sideRow(direction: 1 | -1): boolean;
  loadMore(at: number): void;
  toggleDetails(): void;
  permRows(): readonly PermRow[];
  movePerm(delta: number): void;
  choosePerm(at?: number): Promise<void>;
  previewImport(): Promise<void>;
  confirmImport(): Promise<void>;
  cancelImport(): void;
  confirmStarter(): Promise<void>;
  toggleCatalogs(): void;
}

/** The first-run flow's logic: steps, the live theme preview and writing `onboarding.done`. */
export function createOnboardingPage(deps: {
  readonly settings: Settings;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly config: () => SypiConfig;
  /** Every theme, for when `onboarding.themes` lists none. */
  readonly themes: () => readonly ThemeChoice[];
  readonly admin: ProfileAdmin;
  readonly extensions: ExtensionsSource;
  readonly models: ModelsSource;
}): OnboardingPage {
  const { settings, app, actions } = deps;
  const state = createStore<PageState>({
    open: false,
    step: 0,
    skipped: [],
    steps: [],
    original: "",
    notice: undefined,
    firstRun: false,
    flow: START_FLOW,
    busy: false,
    switches: { sandbox: false, trust: false },
  });
  const patch = (changes: Partial<PageState>): void => state.set((s) => ({ ...s, ...changes }));
  let inFlight = 0;
  /** Incremented on every open/close so queued advances from a prior run cannot advance a reopened wizard. */
  let generation = 0;
  /** Marks the page busy while `work` is out; calls overlap only through typed-ahead Nexts. */
  const track = async <T>(work: Promise<T>): Promise<T> => {
    const gen = generation;
    if (inFlight++ === 0) patch({ busy: true });
    try {
      return await work;
    } finally {
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight === 0 && gen === generation) patch({ busy: false });
    }
  };
  /** `work`, unless a call is already out: a second press of the same button sends nothing. */
  const once = async (work: () => Promise<void>): Promise<void> => {
    if (inFlight === 0) await track(work());
  };
  const themeColumns = (): readonly [ThemeChoice[], ThemeChoice[]] => {
    const all = deps.themes();
    const chosen = deps.config().onboarding.themes;
    const offered =
      chosen.length > 0 ? chosen.flatMap((id) => all.find((theme) => theme.id === id) ?? []) : all;
    return [
      offered.filter((theme) => theme.scheme === "dark"),
      offered.filter((theme) => theme.scheme === "light"),
    ];
  };
  const showTheme = (id: string): void => void actions.run("theme.set", id);
  const write = <T>(definition: SettingDefinition<T>, value: T): void => {
    if (!settings.set(definition, value, "global").ok) settings.set(definition, value, "live");
  };
  const close = (keepTheme: boolean): void => {
    const { original } = state.get();
    const chosen = app.get().themeId;
    generation += 1;
    inFlight = 0;
    queued = Promise.resolve();
    // A skipped preview goes back first, so the page never closes onto a theme that was not kept.
    if (!keepTheme && chosen !== original) showTheme(original);
    bundles.clear();
    patch({ open: false, step: 0, skipped: [], notice: undefined, flow: START_FLOW, busy: false });
    // Each save rewrites the settings file and reloads every layer (tens of milliseconds); held
    // back a turn, the page closes on the next frame instead of after them.
    setTimeout(() => {
      if (keepTheme && chosen !== original) write(themeId, chosen);
      write(onboardingDone, true);
    }, 0);
  };
  const starters = () => startersOf(deps.config().onboarding.starters);
  const flow = profileFlow({
    admin: deps.admin,
    text: () => deps.config().onboarding.text,
    starters,
    page: () => deps.config().onboarding.foundRows,
    get: () => state.get().flow,
    set: (change, notice) =>
      state.set((s) => ({
        ...s,
        flow: { ...s.flow, ...change },
        ...(notice === undefined ? {} : { notice: notice ?? undefined }),
      })),
  });
  const tools = createToolSwitches(settings);
  const rowsOfPerms = (): readonly PermRow[] => {
    const { created, confirmed, customize } = state.get().flow;
    return permRows(starters(), created !== undefined && !confirmed, customize);
  };
  const bundles = createBundles(deps.extensions, {
    confirmRemove: () => false,
    offered: firstRunBundles,
  });
  /** The bundles step's Next: true when nothing is left to review. It never installs. */
  const bundlesNext = async (): Promise<boolean> => {
    const { outcome, review, chosen, custom } = bundles.state.get();
    if (outcome !== undefined && outcome.failed.length > 0) return true;
    if (review === undefined && chosen.length + custom.length > 0) await bundles.reviewChosen();
    return bundles.state.get().review === undefined;
  };
  const go = (to: number): void => {
    const { steps } = state.get();
    if (to >= steps.length) return close(true);
    patch({ step: Math.max(0, to), notice: undefined });
    if (steps[to] === "grants") {
      const starter = state.get().flow.created?.offer.starter;
      const at = rowsOfPerms().findIndex((row) => row.kind === "preset" && row.starter === starter);
      patch({ flow: { ...state.get().flow, permCursor: Math.max(0, at) } });
      void flow.readGrants();
    }
    if (steps[to] === "import") void flow.scan();
    if (steps[to] === "bundles") void bundles.load(!deps.config().onboarding.done);
    if (steps[to] === "done")
      void hasAccount(deps.models).then((connected) => patch({ connected }));
  };

  const advance = async (): Promise<void> => {
    const gen = generation;
    const s = state.get();
    if (!s.open) return;
    const id = s.steps[s.step];
    if (id === "bundles") {
      const settled = await track(bundlesNext());
      if (!settled || gen !== generation || !state.get().open) return;
      bundles.clear();
      return go(s.step + 1);
    }
    const started = id === "starter" ? await track(flow.start()) : { ok: true };
    if (gen !== generation || !state.get().open) return;
    if (!started.ok) return;
    const unconnected = id === "provider" && !(await hasAccount(deps.models));
    if (gen !== generation || !state.get().open) return;
    if (unconnected) patch({ skipped: [...new Set([...state.get().skipped, id])] });
    go(s.step + 1);
    if ("notice" in started) patch({ notice: started.notice });
  };
  const installBundles = async (): Promise<void> => {
    const gen = generation;
    if (bundles.state.get().review === undefined) return;
    await track(bundles.installReviewed());
    const { outcome } = bundles.state.get();
    if (gen !== generation || outcome === undefined || outcome.failed.length > 0) return;
    const text = deps.config().onboarding.text["bundleInstalledNotice"] ?? "";
    bundles.clear();
    go(state.get().step + 1);
    patch({ notice: fill(text, { done: outcome.done.length, total: outcome.total }) });
  };
  let queued: Promise<unknown> = Promise.resolve();
  /** Typed-ahead Nexts go one after another: each starts from the step the one before reached. */
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const run = queued.then(work);
    queued = run.catch(() => undefined);
    return run;
  };

  return {
    state,
    bundles,
    tools,
    themeColumns,
    keyGroups: () => keyGroups(deps.config(), actions),
    open() {
      const steps = deps.config().onboarding.steps;
      generation += 1;
      inFlight = 0;
      queued = Promise.resolve();
      patch({
        open: steps.length > 0,
        step: 0,
        steps,
        skipped: [],
        connected: undefined,
        original: app.get().themeId,
        notice: undefined,
        firstRun: !deps.config().onboarding.done,
        flow: START_FLOW,
        busy: false,
        switches: permSwitches(settings),
      });
      bundles.clear(true);
      if (steps[0] === "import") void flow.scan();
      if (steps[0] === "bundles") void bundles.load(!deps.config().onboarding.done);
      app.set((now) => {
        const { signedIn: _signedIn, modelChosen: _modelChosen, ...rest } = now;
        return rest;
      });
    },
    goTo(index) {
      const s = state.get();
      if (!s.open || index < 0 || index > s.step || index >= s.steps.length) return;
      if (s.steps[s.step] === "bundles" && bundles.state.get().review !== undefined)
        bundles.cancelReview();
      if (s.steps[s.step] === "import" && s.flow.preview !== undefined) flow.cancelImport();
      go(index);
    },
    next() {
      const at = state.get();
      patch({ skipped: at.skipped.filter((id) => id !== at.steps[at.step]) });
      return inTurn(advance);
    },
    installBundles: () => inTurn(installBundles),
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
      patch({ skipped: [...new Set([...s.skipped, s.steps[s.step] ?? ""])] });
      go(s.step + 1);
    },
    tour() {
      close(true);
      if (actions.get(TOUR_RUN) !== undefined) void actions.run(TOUR_RUN);
    },
    reloadBundles() {
      const { open, steps, step } = state.get();
      if (open && steps[step] === "bundles") void bundles.load(!deps.config().onboarding.done);
    },
    skipAll: () => close(false),
    moveTheme(delta) {
      const columns = themeColumns();
      const { column, row } = themePosition(columns, app.get().themeId);
      const list = columns[column];
      const next = list[Math.max(0, Math.min(list.length - 1, (row < 0 ? 0 : row) + delta))];
      if (next !== undefined) showTheme(next.id);
    },
    crossTheme(direction) {
      const columns = themeColumns();
      const { column, row } = themePosition(columns, app.get().themeId);
      const other = column + direction;
      if (other !== 0 && other !== 1) return false;
      const list = columns[other];
      const next = list[Math.min(list.length - 1, Math.max(0, row))];
      if (next === undefined) return false;
      showTheme(next.id);
      return true;
    },
    starters,
    moveStarter: (delta) => flow.move(delta),
    chooseStarter: (at) => flow.move(at - state.get().flow.choice),
    selectTheme: showTheme,
    openRow: (at) => flow.activate(at),
    sideRow: (direction) => flow.side(direction),
    loadMore: (at) => flow.loadMore(at),
    moveFound: (delta) => flow.moveCursor(delta),
    togglePick: (at) => flow.togglePick(at),
    toggleDetails: () => flow.toggleDetails(),
    permRows: rowsOfPerms,
    movePerm: (delta) => flow.movePerm(delta, rowsOfPerms().length),
    async choosePerm(at = state.get().flow.permCursor) {
      const row = rowsOfPerms()[at];
      if (row === undefined) return;
      flow.movePerm(at - state.get().flow.permCursor, rowsOfPerms().length);
      if (row.kind === "customize") return flow.toggleCustomize(at);
      if (row.kind === "sandbox" || row.kind === "trust")
        return patch({ switches: flipSwitch(settings, row.kind) });
      if (row.kind === "tool") return tools.toggle(row.tool);
      const used = await track(flow.useStarter(row.starter));
      if (used.ok) await flow.readGrants();
    },
    previewImport: () => once(() => flow.preview()),
    confirmImport: () => once(() => flow.confirmImport()),
    cancelImport: () => flow.cancelImport(),
    confirmStarter: () => once(() => flow.confirmStarter()),
    toggleCatalogs() {
      const on = modelSources(settings.get(modelsSources));
      const all = RECOMMENDED_MODEL_SOURCES.every((source) => on.includes(source));
      const next = (all ? DEFAULT_MODEL_SOURCES : RECOMMENDED_MODEL_SOURCES).join(",");
      // The scope the model picker's Turn on catalogs writes, so one turns off what the other turned on.
      const scope = settings.profile === undefined ? "global" : "profile";
      if (!settings.set(modelsSources, next, scope).ok) settings.set(modelsSources, next, "live");
    },
    providers: () => signInProviders(deps.models),
    async act(action, argument) {
      if (actions.get(action) === undefined) {
        patch({ notice: deps.config().onboarding.text["unavailable"] });
        return;
      }
      const result = await actions.run(action, argument);
      patch({ notice: result.ok ? undefined : result.reason });
    },
  };
}
