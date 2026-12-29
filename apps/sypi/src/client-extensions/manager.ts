import type { ActionMeta, ActionSpec } from "../actions/registry.ts";
import type { SypiConfig } from "../config/schema.ts";
import type { FeatureContext } from "../features/feature.ts";
import type { InstalledExtension } from "../runtime/extensions.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import type { PluginViews } from "../runtime/plugin-views.ts";
import type { ClientModule } from "./api.ts";
import { createPages, pageActionId } from "./pages.ts";
import { createSharedTerminals, type SharedTerminals } from "./terminals.ts";
import { viewPage } from "./view-page.tsx";

/** A client half that ships with the client: the module, and the actions its package adds. */
export interface ClientModuleLoader {
  /** Imports the module; called on first use, never at startup. */
  readonly load: () => Promise<ClientModule>;
  /** The module also ships a Zen (and Minimal) rendering; without it the package is drawn in Full only. */
  readonly zen?: true;
  readonly actions?: (keys: SypiConfig["keys"]) => readonly ActionMeta[];
}
export type ClientModuleLoaders = Readonly<Record<string, ClientModuleLoader>>;

export interface ClientExtensions {
  /** Makes the screen match `installed`: enabled packages add their entries, the rest are undone. */
  sync(installed: readonly InstalledExtension[]): void;
  dispose(): void;
  /** Loads the module of every enabled package now, as a first use would (for tests). */
  warm(): Promise<void>;
}

type Held = Awaited<ReturnType<SharedTerminals["acquire"]>>;

interface Running {
  readonly version: string;
  readonly module: string | undefined;
  /** Loads and runs the module once; resolves when it has or it failed (which undoes the package). */
  readonly activate: () => Promise<void>;
  /** Undone newest first: the module, then the terminals, pages and entries the host added. */
  readonly undo: (() => void)[];
}

/**
 * Adds what an enabled package declares in `clientSurfaces` and undoes it when the package is
 * turned off, removed or changes version. Bundled modules are stubs that load on first use.
 */
export function createClientExtensions(deps: {
  readonly context: FeatureContext;
  readonly control: RuntimeControl;
  readonly home: string;
  readonly loaders: ClientModuleLoaders;
  /** What packages publish; without it a package's view pages are not drawn. */
  readonly views?: PluginViews;
  readonly dataRoot?: string;
}): ClientExtensions {
  const { context } = deps;
  const { actions } = context;
  const running = new Map<string, Running>();
  const shared = createSharedTerminals();
  let closed = false;
  const stop = (id: string): void => {
    const entry = running.get(id);
    running.delete(id);
    for (const undo of entry?.undo.toReversed() ?? []) undo();
  };
  const start = (extension: InstalledExtension): void => {
    const found = extension.clientSurfaces;
    if (found === undefined) return;
    const declared = found;
    const loader = declared.module === undefined ? undefined : deps.loaders[declared.module];
    if (declared.module !== undefined && loader === undefined) return;
    const { id } = extension;
    const owner = `plugin:${id}` as const;
    const set = context.config.get().ui.mode;
    // Inline draws as Minimal does.
    const mode = set === "inline" ? "minimal" : set;
    // A package is drawn where it says it is (default both); a client module needs its own non-Full rendering for Minimal (Zen draws as Full).
    const available =
      (extension.modes ?? ["full", "minimal", "zen"]).includes(mode) &&
      (mode !== "minimal" || declared.module === undefined || loader?.zen === true);
    const undo: (() => void)[] = [];
    let activation: Promise<void> | undefined;
    const entry: Running = {
      version: extension.version,
      module: declared.module,
      undo,
      activate: () => (activation ??= available ? activateModule() : Promise.resolve()),
    };
    running.set(id, entry);
    if (!available) {
      // Its entries stay findable and say why they do nothing here.
      const metas: readonly ActionMeta[] = [
        ...declared.pages.map((page) => ({
          id: pageActionId(id, page.id),
          title: page.title,
          slash: page.slash,
          ...(page.icon === undefined ? {} : { icon: page.icon }),
        })),
        ...(loader === undefined
          ? declared.terminals.map((terminal) => ({
              id: `terminal.${id}.${terminal.id}`,
              title: `Open ${terminal.title}`,
              icon: "terminal",
            }))
          : (loader.actions?.(context.config.get().keys) ?? [])),
      ];
      for (const meta of metas)
        undo.push(
          actions.provide({
            ...meta,
            owner,
            run: async () => ({
              ok: false,
              reason: `${actions.title(meta)} is unavailable in the ${mode === "zen" ? "Zen" : mode === "minimal" ? "Minimal" : "Full"} interface`,
            }),
          }),
        );
      return;
    }

    /** The action as a stub: its look and keys now, its behaviour from the module once that loads. */
    const stub = (meta: ActionMeta): void => {
      const run: ActionSpec["run"] = async (argument) => {
        await entry.activate();
        const now = actions.get(meta.id);
        if (now === undefined || now.run === run)
          return { ok: false, reason: `${actions.title(meta)} is not available` };
        return now.run(argument);
      };
      undo.push(actions.provide({ ...meta, owner, run }));
    };

    let terminals: Promise<Held> | undefined;
    let held: Held | undefined;
    let gone = false;
    const terminalsOf = (): Promise<Held> =>
      (terminals ??= shared.acquire(id, declared, context).then((next) => {
        if (gone) next.dispose();
        else held = next;
        return next;
      }));
    undo.push(() => {
      gone = true;
      held?.dispose();
    });

    const surfaces = createPages(context, id, declared);
    undo.push(surfaces.dispose);
    for (const page of declared.pages) {
      if (page.view !== undefined) {
        if (deps.views !== undefined)
          surfaces.pages.register(
            page.id,
            viewPage({
              context,
              views: deps.views,
              dataRoot: deps.dataRoot,
              pkg: id,
              view: page.view,
              title: page.title,
            }),
          );
      } else
        stub({
          id: pageActionId(id, page.id),
          title: page.title,
          slash: page.slash,
          ...(page.icon === undefined ? {} : { icon: page.icon }),
        });
    }
    if (loader === undefined)
      for (const terminal of declared.terminals)
        undo.push(
          actions.provide({
            id: `terminal.${id}.${terminal.id}`,
            title: `Open ${terminal.title}`,
            icon: "terminal",
            owner,
            run: async () => (await terminalsOf()).terminals.open(terminal.id),
          }),
        );
    else for (const meta of loader.actions?.(context.config.get().keys) ?? []) stub(meta);

    async function activateModule(): Promise<void> {
      if (loader === undefined) return;
      try {
        const module = await loader.load();
        const handle = declared.terminals.length > 0 ? await terminalsOf() : undefined;
        // Turned off or replaced while the module was loading.
        if (closed || running.get(id) !== entry) return;
        undo.push(
          module.activate({
            package: { id, version: extension.version },
            context,
            control: deps.control,
            home: deps.home,
            pages: surfaces.pages,
            terminals: handle?.terminals,
          }),
        );
      } catch {
        // A module that breaks adds nothing: what it had registered, and the stubs, are dropped.
        if (running.get(id) === entry) stop(id);
      }
    }
  };
  return {
    sync(installed) {
      const wanted = new Map(
        installed
          .filter((extension) => extension.enabled && extension.failed !== true)
          .map((extension) => [extension.id, extension]),
      );
      // One package per client module, the first by id: two would each keep their own copy of its
      // records (an installed `stats` beside the `usage-insights` that took its page over).
      const taken = new Set<string>();
      for (const id of [...wanted.keys()].toSorted()) {
        const module = wanted.get(id)?.clientSurfaces?.module;
        if (module === undefined) continue;
        if (taken.has(module)) wanted.delete(id);
        else taken.add(module);
      }
      for (const [id, entry] of running) {
        const next = wanted.get(id);
        if (
          next === undefined ||
          next.version !== entry.version ||
          next.clientSurfaces?.module !== entry.module
        )
          stop(id);
      }
      for (const [id, extension] of wanted) if (!running.has(id)) start(extension);
    },
    warm: async () => void (await Promise.all([...running.values()].map((e) => e.activate()))),
    dispose() {
      closed = true;
      for (const id of running.keys()) stop(id);
      shared.dispose();
    },
  };
}
