import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionIndex,
  type SettingsRouteRegistration,
  type ToolInfo,
  getAgentDir,
  legend,
} from "@synthryn/sypi-coding-agent/extension-api";
import { truncateToWidth, type RenderContext, visibleWidth } from "@synthryn/sypi-tui";
import {
  entrySource,
  isInstalled,
  readIndex,
  readInstallList,
  readSeedCatalog,
  synthesizeEntry,
  unshippedSourceRefusal,
} from "./catalog.ts";
import {
  ExtensionPicker,
  measureTokenFacts,
  type Fg,
  type InstallStage,
  type PickerResult,
  type PickerRow,
} from "./picker.ts";
import { sourceRoutesForEntries } from "./source-routes.ts";

type Notify = (message: string, level: "info" | "warning" | "error") => void;

export const UNREADABLE_LIST = "ext cannot read the install list - fix settings.json, then retry";
const EMPTY_FRAME_LEGEND = legend({ bindings: [] });
const DETAIL_OVERFLOW_HINT = "↓ more details · tab to inspect";
const INSTALL_ACTION_OVERFLOW_HINT = "action  enter/click to install";
const REMOVE_ACTION_OVERFLOW_HINT = "action  enter/click to remove";

export interface ExtensionSettingsActions {
  install(
    ctx: ExtensionCommandContext,
    row: PickerRow,
    onStage: (stage: InstallStage) => void,
  ): Promise<{ readonly message: string; readonly ok: boolean }>;
  remove(
    ctx: ExtensionCommandContext,
    row: PickerRow,
  ): { readonly message: string; readonly ok: boolean };
  reload(ctx: ExtensionCommandContext): Promise<void>;
}

interface PickerCatalog {
  readonly rows: PickerRow[];
  readonly index: ExtensionIndex;
}

interface PickerSetup {
  readonly rows: readonly PickerRow[];
  readonly tokenFacts: ReturnType<typeof measureTokenFacts>;
  readonly catalogNote: string;
  readonly debugInstallAll: boolean;
}

interface ExtensionPickerRenderHost {
  readonly foreground: Fg;
  readonly bold?: (text: string) => string;
  requestRender(): void;
}

interface ExtensionPickerSurfaceHost extends ExtensionPickerRenderHost {
  complete(result: PickerResult | undefined): void;
}

interface DirectSettingsHost extends ExtensionPickerRenderHost {
  close(): void;
}

interface DirectSettingsRoute extends SettingsRouteRegistration {
  readonly content: (ctx: ExtensionCommandContext, host: DirectSettingsHost) => ExtensionPicker;
}

function detailOverflowHint(width: number): string {
  if (width >= 20) return "↓ more · tab inspect";
  if (width >= 12) return "↓ more · tab";
  return truncateToWidth("↓ more", width, "");
}

function actionOverflowHint(width: number, action: "install" | "remove"): string {
  const clickHint = `enter/click ${action}s`;
  return width >= clickHint.length ? clickHint : truncateToWidth(`enter ${action}`, width, "");
}

function fitSurfaceLine(line: string, width: number): string {
  const responsive = line
    .replace(DETAIL_OVERFLOW_HINT, detailOverflowHint(width))
    .replace(INSTALL_ACTION_OVERFLOW_HINT, actionOverflowHint(width, "install"))
    .replace(REMOVE_ACTION_OVERFLOW_HINT, actionOverflowHint(width, "remove"));
  return visibleWidth(responsive) <= width ? responsive : truncateToWidth(responsive, width, "");
}

class ExtensionPickerSurface extends ExtensionPicker {
  override render(width: number, context?: RenderContext): string[] {
    const columns = Math.max(1, Math.floor(width));
    return super.render(columns, context).map((line) => fitSurfaceLine(line, columns));
  }
}

function catalogRows(cwd: string, projectTrusted: boolean): PickerCatalog | undefined {
  const list = readInstallList();
  if (list === undefined) return undefined;
  const index = readIndex(cwd, projectTrusted);
  const routes = sourceRoutesForEntries(index.extensions, cwd);
  const rows: PickerRow[] = index.extensions.map((entry, position) => {
    const npmSource = entrySource(entry);
    const checkoutSource = routes[position]?.localSource;
    const gitSource = routes[position]?.gitSource;
    const installedSource = [npmSource, checkoutSource, gitSource].find(
      (source): source is string => source !== undefined && isInstalled(list, source),
    );
    return {
      entry,
      source: installedSource ?? npmSource,
      installed: installedSource !== undefined,
      ...(checkoutSource === undefined ? {} : { localSource: checkoutSource }),
      ...(gitSource === undefined ? {} : { gitSource }),
    };
  });
  const covered = new Set(
    rows.flatMap((row) => [row.source, entrySource(row.entry), row.localSource, row.gitSource]),
  );
  for (const source of list.sources) {
    if (covered.has(source) || unshippedSourceRefusal(source) !== undefined) continue;
    rows.push({ entry: synthesizeEntry(source, getAgentDir()), source, installed: true });
  }
  return { rows, index };
}

function preparePicker(
  ctx: ExtensionCommandContext,
  getAllTools: () => readonly ToolInfo[],
): PickerSetup | undefined {
  const catalog = catalogRows(ctx.cwd, ctx.isProjectTrusted());
  if (catalog === undefined) return undefined;
  const indexedNames = new Set(catalog.index.extensions.map((entry) => entry.name));
  const withheldCount = readSeedCatalog().extensions.filter(
    (entry) => unshippedSourceRefusal(entry.name) !== undefined && !indexedNames.has(entry.name),
  ).length;
  return {
    rows: catalog.rows,
    tokenFacts: measureTokenFacts(catalog.rows, getAllTools()),
    catalogNote: `${catalog.index.extensions.length} available${withheldCount === 0 ? "" : ` · ${withheldCount} withheld`}`,
    debugInstallAll: catalog.rows.some(
      (row) => row.localSource !== undefined && !row.installed && row.entry.core !== true,
    ),
  };
}

function createExtensionPickerSurface(
  ctx: ExtensionCommandContext,
  setup: PickerSetup,
  reloadSetup: () => PickerSetup | undefined,
  actions: ExtensionSettingsActions,
  host: ExtensionPickerSurfaceHost,
): ExtensionPicker {
  return new ExtensionPickerSurface({
    rows: setup.rows,
    tokenFacts: setup.tokenFacts,
    fg: host.foreground,
    ...(host.bold === undefined ? {} : { bold: host.bold }),
    requestRender: () => host.requestRender(),
    done: (result) => host.complete(result),
    performInstall: (row, onStage) => actions.install(ctx, row, onStage),
    performRemove: (row) => actions.remove(ctx, row),
    catalogNote: setup.catalogNote,
    debugInstallAll: setup.debugInstallAll,
    loadCatalog: async (signal) => {
      if (signal.aborted) return setup;
      const refreshed = reloadSetup();
      if (refreshed === undefined) throw new Error(UNREADABLE_LIST);
      return refreshed;
    },
  });
}

function pickerSucceeded(result: PickerResult): boolean {
  return result.ok || result.results?.some((entry) => entry.ok) === true;
}

async function runBoard(
  ctx: ExtensionCommandContext,
  notify: Notify,
  getAllTools: () => readonly ToolInfo[],
  actions: ExtensionSettingsActions,
): Promise<void> {
  const setup = preparePicker(ctx, getAllTools);
  if (setup === undefined) {
    notify(UNREADABLE_LIST, "error");
    return;
  }
  if (setup.rows.length === 0) {
    notify(
      "ext lists no installable optional extensions - add one to the catalog, then reopen Settings > extensions",
      "info",
    );
    return;
  }
  const chosen = await (typeof ctx.ui.runBoard === "function"
    ? ctx.ui
        .runBoard<PickerResult | undefined>({
          factory: (tui, theme, _keybindings, done) =>
            createExtensionPickerSurface(
              ctx,
              setup,
              () => preparePicker(ctx, getAllTools),
              actions,
              {
                foreground: (color, text) => theme.fg(color, text),
                bold: (text) => theme.bold(text),
                requestRender: (): void => tui.requestRender(),
                complete: done,
              },
            ),
          frame: {
            title: "extensions",
            size: "fullscreen",
            legend: EMPTY_FRAME_LEGEND,
            cancelValue: (): undefined => undefined,
          },
          dialog: async (): Promise<undefined> => undefined,
          headless: (): undefined => undefined,
        })
        .then((run) => run.value)
    : ctx.ui.custom<PickerResult | undefined>(
        (tui, theme, _keybindings, done) =>
          createExtensionPickerSurface(ctx, setup, () => preparePicker(ctx, getAllTools), actions, {
            foreground: (color, text) => theme.fg(color, text),
            bold: (text) => theme.bold(text),
            requestRender: (): void => tui.requestRender(),
            complete: done,
          }),
        { overlay: true },
      ));
  if (chosen === undefined) return;
  notify(chosen.message, chosen.ok ? "info" : "warning");
  if (pickerSucceeded(chosen)) await actions.reload(ctx);
}

export function registerExtensionSettings(
  api: ExtensionAPI,
  getAllTools: () => readonly ToolInfo[],
  actions: ExtensionSettingsActions,
): void {
  const route: DirectSettingsRoute = {
    id: "extension-ext-catalog",
    category: "extensions",
    label: "extensions",
    description: "browse, install, and remove optional extensions",
    currentValue: () => "open",
    content: (ctx, host) => {
      const notify: Notify = (message, level) => ctx.ui.notify(message, level);
      const prepared = preparePicker(ctx, getAllTools);
      const setup = prepared ?? {
        rows: [],
        tokenFacts: measureTokenFacts([], getAllTools()),
        catalogNote: "install list unavailable",
        debugInstallAll: false,
      };
      if (prepared === undefined) notify(UNREADABLE_LIST, "error");
      else if (prepared.rows.length === 0) {
        notify("ext lists no installable optional extensions", "info");
      }
      return createExtensionPickerSurface(
        ctx,
        setup,
        () => preparePicker(ctx, getAllTools),
        actions,
        {
          foreground: host.foreground,
          requestRender: (): void => host.requestRender(),
          complete: (chosen) => {
            host.close();
            if (chosen === undefined) return;
            notify(chosen.message, chosen.ok ? "info" : "warning");
            if (!pickerSucceeded(chosen)) return;
            void actions.reload(ctx).catch((error: unknown) => {
              notify(error instanceof Error ? error.message : String(error), "warning");
            });
          },
        },
      );
    },
    open: async (ctx) => {
      const notify: Notify = (message, level) => ctx.ui.notify(message, level);
      await runBoard(ctx, notify, getAllTools, actions);
    },
  };
  api.registerSettingsRoute(route);
}
