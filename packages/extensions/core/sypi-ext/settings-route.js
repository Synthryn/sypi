import { getAgentDir } from "@synthryn/sypi-coding-agent/extension-api";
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
function buildPicker(ctx, setup, actions, done, requestRender, foreground) {
  return new ExtensionPicker({
    rows: setup.rows,
    tokenFacts: setup.tokenFacts,
    fg: foreground,
    requestRender,
    done,
    performInstall: (row, onStage) => actions.install(ctx, row, onStage),
    performRemove: (row) => actions.remove(ctx, row),
    catalogNote: setup.catalogNote,
    debugInstallAll: setup.debugInstallAll,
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
            buildPicker(
              ctx,
              setup,
              actions,
              done,
              () => tui.requestRender(),
              (color, text) => theme.fg(color, text),
            ),
          frame: {
            title: "extensions",
            size: "fullscreen",
            cancelValue: () => undefined,
          },
          dialog: async () => undefined,
          headless: () => undefined,
        })
        .then((run) => run.value)
    : ctx.ui.custom(
        (tui, theme, _keybindings, done) =>
          buildPicker(
            ctx,
            setup,
            actions,
            done,
            () => tui.requestRender(),
            (color, text) => theme.fg(color, text),
          ),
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
      return buildPicker(
        ctx,
        setup,
        actions,
        (chosen) => {
          host.close();
          if (chosen === undefined) return;
          notify(chosen.message, chosen.ok ? "info" : "warning");
          if (!pickerSucceeded(chosen)) return;
          void actions.reload(ctx).catch((error) => {
            notify(error instanceof Error ? error.message : String(error), "warning");
          });
        },
        () => host.requestRender(),
        host.foreground,
      );
    },
    open: async (ctx) => {
      const notify = (message, level) => ctx.ui.notify(message, level);
      await runBoard(ctx, notify, getAllTools, actions);
    },
  };
  api.registerSettingsRoute(route);
}
