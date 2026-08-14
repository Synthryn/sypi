import { getAgentDir, legend } from "@synthryn/sypi-coding-agent/extension-api";
import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import {
  entrySource,
  isInstalled,
  readIndex,
  readInstallList,
  readSeedCatalog,
  synthesizeEntry,
  unshippedSourceRefusal,
} from "./catalog.js";
import { ExtensionPicker, measureTokenFacts } from "./picker.js";
import { sourceRoutesForEntries } from "./source-routes.js";
export const UNREADABLE_LIST = "ext cannot read the install list - fix settings.json, then retry";
const EMPTY_FRAME_LEGEND = legend({ bindings: [] });
const DETAIL_OVERFLOW_HINT = "↓ more details · tab to inspect";
const INSTALL_ACTION_OVERFLOW_HINT = "action  enter/click to install";
const REMOVE_ACTION_OVERFLOW_HINT = "action  enter/click to remove";
function detailOverflowHint(width) {
  if (width >= 20) return "↓ more · tab inspect";
  if (width >= 12) return "↓ more · tab";
  return truncateToWidth("↓ more", width, "");
}
function actionOverflowHint(width, action) {
  const clickHint = `enter/click ${action}s`;
  return width >= clickHint.length ? clickHint : truncateToWidth(`enter ${action}`, width, "");
}
function fitSurfaceLine(line, width) {
  const responsive = line
    .replace(DETAIL_OVERFLOW_HINT, detailOverflowHint(width))
    .replace(INSTALL_ACTION_OVERFLOW_HINT, actionOverflowHint(width, "install"))
    .replace(REMOVE_ACTION_OVERFLOW_HINT, actionOverflowHint(width, "remove"));
  return visibleWidth(responsive) <= width ? responsive : truncateToWidth(responsive, width, "");
}
class ExtensionPickerSurface extends ExtensionPicker {
  render(width, context) {
    const columns = Math.max(1, Math.floor(width));
    return super.render(columns, context).map((line) => fitSurfaceLine(line, columns));
  }
}
function catalogRows(cwd, projectTrusted) {
  const list = readInstallList();
  if (list === undefined) return undefined;
  const index = readIndex(cwd, projectTrusted);
  const routes = sourceRoutesForEntries(index.extensions, cwd);
  const rows = index.extensions.map((entry, position) => {
    const npmSource = entrySource(entry);
    const checkoutSource = routes[position]?.localSource;
    const gitSource = routes[position]?.gitSource;
    const installedSource = [npmSource, checkoutSource, gitSource].find(
      (source) => source !== undefined && isInstalled(list, source),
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
function preparePicker(ctx, getAllTools) {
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
function createExtensionPickerSurface(ctx, setup, reloadSetup, actions, host) {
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
function pickerSucceeded(result) {
  return result.ok || result.results?.some((entry) => entry.ok) === true;
}
async function runBoard(ctx, notify, getAllTools, actions) {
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
        .runBoard({
          factory: (tui, theme, _keybindings, done) =>
            createExtensionPickerSurface(
              ctx,
              setup,
              () => preparePicker(ctx, getAllTools),
              actions,
              {
                foreground: (color, text) => theme.fg(color, text),
                bold: (text) => theme.bold(text),
                requestRender: () => tui.requestRender(),
                complete: done,
              },
            ),
          frame: {
            title: "extensions",
            size: "fullscreen",
            legend: EMPTY_FRAME_LEGEND,
            cancelValue: () => undefined,
          },
          dialog: async () => undefined,
          headless: () => undefined,
        })
        .then((run) => run.value)
    : ctx.ui.custom(
        (tui, theme, _keybindings, done) =>
          createExtensionPickerSurface(ctx, setup, () => preparePicker(ctx, getAllTools), actions, {
            foreground: (color, text) => theme.fg(color, text),
            bold: (text) => theme.bold(text),
            requestRender: () => tui.requestRender(),
            complete: done,
          }),
        { overlay: true },
      ));
  if (chosen === undefined) return;
  notify(chosen.message, chosen.ok ? "info" : "warning");
  if (pickerSucceeded(chosen)) await actions.reload(ctx);
}
export function registerExtensionSettings(api, getAllTools, actions) {
  const route = {
    id: "extension-ext-catalog",
    category: "extensions",
    label: "extensions",
    description: "browse, install, and remove optional extensions",
    currentValue: () => "open",
    content: (ctx, host) => {
      const notify = (message, level) => ctx.ui.notify(message, level);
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
          requestRender: () => host.requestRender(),
          complete: (chosen) => {
            host.close();
            if (chosen === undefined) return;
            notify(chosen.message, chosen.ok ? "info" : "warning");
            if (!pickerSucceeded(chosen)) return;
            void actions.reload(ctx).catch((error) => {
              notify(error instanceof Error ? error.message : String(error), "warning");
            });
          },
        },
      );
    },
    open: async (ctx) => {
      const notify = (message, level) => ctx.ui.notify(message, level);
      await runBoard(ctx, notify, getAllTools, actions);
    },
  };
  api.registerSettingsRoute(route);
}
