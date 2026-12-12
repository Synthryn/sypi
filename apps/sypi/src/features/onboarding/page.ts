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
import { createToolSwitches, type ToolSwitches } from "../grants/tool-switches.ts";
import { permRows, type PermRow } from "./permission-lines.ts";
import { modelSources, modelsSources } from "../../config/domains/models-catalogs.ts";
import {
  DEFAULT_MODEL_SOURCES,
  RECOMMENDED_MODEL_SOURCES,
} from "../../../../../packages/runtime/src/providers/_catalogs/types.ts";
import { buildCatalog, type ResolvedAction } from "../../actions/catalog.ts";

/** A titled group on the key basics step: its actions with their current keys. */
export interface KeyGroup {
  readonly title: string;
  readonly actions: readonly ResolvedAction[];
}

/** A theme the theme step offers; the step lists dark and light ones in two columns. */
export interface ThemeChoice {
  readonly id: string;
  readonly name: string;
  readonly scheme: "dark" | "light";
}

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
  /** A runtime call the flow waits on is out: its button shows it, and a second press does nothing. */
  readonly busy: boolean;
}

export interface OnboardingPage {
  readonly state: Store<PageState>;
  /** The bundles step: the cards, the combined review and the install. */
  readonly bundles: Bundles;
  /** The tools offered to the agent, switched under "Customize" on the permissions step. */
  readonly tools: ToolSwitches;
  open(): void;
  /** Keep this step's choice and go on; the starter step makes its profile first and stays if that fails. */
  next(): Promise<void>;
  back(): void;
  /** Leave this step's choice undone (a previewed theme goes back) and go on. */
  skipStep(): void;
  skipAll(): void;
  /** Move up or down the theme's column, previewing each theme live. */
  moveTheme(delta: number): void;
  /**
   * Move to the other column's theme on the same row (clamped), previewing it; false when there is
   * no column that way, so the arrow goes to the step instead.
   */
  crossTheme(direction: 1 | -1): boolean;
  /** Preview this theme live (a click on its card). */
  selectTheme(id: string): void;
  /** The themes on offer: the dark column, then the light one. */
  themeColumns(): readonly [readonly ThemeChoice[], readonly ThemeChoice[]];
  /** The key basics groups, keys read from the live keymap; groups with no known action are left out. */
  keyGroups(): readonly KeyGroup[];
  /** What the runtime lists changed (it finished attaching): the bundles step reads it again. */
  reloadBundles(): void;
  /** Run the step's button action; its refusal becomes the notice. */
  act(action: string): Promise<void>;
  /** The starters on offer, the blank choice first. */
  starters(): readonly string[];
  moveStarter(delta: number): void;
  /** Choose the starter at this index of `starters()` (a click on its card). */
  chooseStarter(at: number): void;
  /** Move the highlight through the import tree. */
  moveFound(delta: number): void;
  /** Pick the item at `at` (or the highlighted row), or everything a folder or the first row holds. */
  togglePick(at?: number): void;
  /** Open or close the folder at `at` (or the highlighted one); false when that row is no folder. */
  openRow(at?: number): boolean;
  /** Right opens or enters a folder, Left closes it or goes up; false when there was nothing to do. */
  sideRow(direction: 1 | -1): boolean;
  /** Show the next page of a long folder; `at` is its "load more" row. */
  loadMore(at: number): void;
  /** Show or hide the exact rules on the permissions step. */
  toggleDetails(): void;
  /** The permissions step's rows: the presets, "Customize", then the tools while customizing. */
  permRows(): readonly PermRow[];
  movePerm(delta: number): void;
  /** Space or a click on row `at` (or the highlighted one): use that preset, open "Customize", switch that tool. */
  choosePerm(at?: number): Promise<void>;
  previewImport(): Promise<void>;
  confirmImport(): Promise<void>;
  cancelImport(): void;
  confirmStarter(): Promise<void>;
  /** All the public model catalogs on, or all off when every one already is. */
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
    busy: false,
  });
  const patch = (changes: Partial<PageState>): void => state.set((s) => ({ ...s, ...changes }));
  let inFlight = 0;
  /** Marks the page busy while `work` is out; calls overlap only through typed-ahead Nexts. */
  const track = async <T>(work: Promise<T>): Promise<T> => {
    if (inFlight++ === 0) patch({ busy: true });
    try {
      return await work;
    } finally {
      if (--inFlight === 0) patch({ busy: false });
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
  /** The column and row of the theme in use; the first dark theme when it is not on offer. */
  const themeAt = (
    columns: readonly [ThemeChoice[], ThemeChoice[]],
  ): { readonly column: 0 | 1; readonly row: number } => {
    const id = app.get().themeId;
    for (const column of [0, 1] as const) {
      const row = columns[column].findIndex((theme) => theme.id === id);
      if (row >= 0) return { column, row };
    }
    return { column: columns[0].length > 0 ? 0 : 1, row: -1 };
  };
  const showTheme = (id: string): void => void actions.run("theme.set", id);
  const write = <T>(definition: SettingDefinition<T>, value: T): void => {
    if (!settings.set(definition, value, "global").ok) settings.set(definition, value, "live");
  };
  const close = (keepTheme: boolean): void => {
    const { original } = state.get();
    const chosen = app.get().themeId;
    // A skipped preview goes back first, so the page never closes onto a theme that was not kept.
    if (!keepTheme && chosen !== original) showTheme(original);
    patch({ open: false, notice: undefined });
    // Each save rewrites the settings file and reloads every layer (tens of milliseconds); held
    // back a turn, the page closes on the next frame instead of after them.
    setTimeout(() => {
      if (keepTheme && chosen !== original) write(themeId, chosen);
      write(onboardingDone, true);
    }, 0);
  };
  const starters = (): readonly string[] => startersOf(deps.config().onboarding.starters);
  const flow = profileFlow({
    admin: deps.admin,
    text: () => deps.config().onboarding.text,
    starters: () => startersOf(deps.config().onboarding.starters),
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
    if (steps[to] === "grants") {
      const starter = state.get().flow.created?.offer.starter;
      const at = rowsOfPerms().findIndex((row) => row.kind === "preset" && row.starter === starter);
      patch({ flow: { ...state.get().flow, permCursor: Math.max(0, at) } });
      void flow.readGrants();
    }
    if (steps[to] === "import") void flow.scan();
    if (steps[to] === "bundles") void bundles.load();
  };

  const advance = async (): Promise<void> => {
    const s = state.get();
    if (!s.open) return;
    const id = s.steps[s.step];
    if (id === "bundles") {
      const settled = await track(bundlesNext());
      if (settled.stay) return;
      bundles.clear();
      go(s.step + 1);
      if (settled.notice !== undefined) patch({ notice: settled.notice });
      return;
    }
    const started = id === "starter" ? await track(flow.start()) : { ok: true };
    if (!started.ok) return;
    go(s.step + 1);
    if ("notice" in started) patch({ notice: started.notice });
  };
  let queued: Promise<unknown> = Promise.resolve();

  return {
    state,
    bundles,
    tools,
    themeColumns,
    keyGroups() {
      const config = deps.config();
      const catalog = buildCatalog(actions.list(), config.actions);
      const titles = (config.onboarding.text["keyGroups"] ?? "").split(";");
      return config.onboarding.keyActions.flatMap((ids, at) => {
        const listed = ids.flatMap(
          (id) => catalog.actions.find((action) => action.id === id) ?? [],
        );
        return listed.length === 0 ? [] : [{ title: titles[at]?.trim() ?? "", actions: listed }];
      });
    },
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
    next() {
      // Typed-ahead Nexts go one after another: each starts from the step the one before reached.
      const run = queued.then(advance);
      queued = run.catch(() => undefined);
      return run;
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
      const columns = themeColumns();
      const { column, row } = themeAt(columns);
      const list = columns[column];
      const next = list[Math.max(0, Math.min(list.length - 1, (row < 0 ? 0 : row) + delta))];
      if (next !== undefined) showTheme(next.id);
    },
    crossTheme(direction) {
      const columns = themeColumns();
      const { column, row } = themeAt(columns);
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
