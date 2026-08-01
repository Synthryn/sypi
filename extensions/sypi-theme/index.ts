/**
 * sypi-theme — the shipped theme library, its on-disk home, and `/theme`.
 *
 * The domain owns one decision: which theme a terminal gets. Everything else
 * is data. A theme that fails to load is named with its reason rather than
 * swapped for a default, because the failure mode a silent fallback hides is a
 * destructive-action prompt rendering as ordinary text.
 */
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { Component, SelectItem } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { agentDir } from "../../core/paths.ts";
import { BOARD_LAYOUT, BOARD_MAX_VISIBLE, mountBoard } from "../../core/tui/board.ts";
import { boundTheme } from "../../core/tui/span.ts";
import { CURSOR_BINDING, COMMIT_BINDING, DISMISS_BINDING } from "../../core/tui/event.ts";
import { legendLine } from "../../core/tui/legend.ts";
import {
  builtinThemeIdentities,
  DEFAULT_THEME,
  detectDepth,
  detectFamily,
  libraryThemes,
  loadCollection,
  migrateThemePreference,
  mirrorThemes,
  seedThemes,
  selectTheme,
} from "./library.ts";

/** Built-ins select by visual identity; user-authored files remain separate rows. */
export function themePickerNames(available: readonly string[]): readonly string[] {
  const builtins = new Set(libraryThemes().map((spec) => spec.name));
  const identities = builtinThemeIdentities().filter((identity) => available.includes(identity));
  const custom = available.filter((name) => !builtins.has(name));
  return [...identities, ...custom].toSorted();
}

/** Where the host's own loader and picker read themes from. */
function hostThemesDir(): string {
  return join(agentDir(), "themes");
}

/** One-line summary per shipped theme, for the board's description column. */
function summaries(): Map<string, string> {
  return new Map(libraryThemes().map((spec) => [spec.name, spec.summary]));
}

/**
 * Put the library on disk and report anything that will not load. Seeding is
 * write-if-absent and mirroring is idempotent, so this is safe every session.
 */
function installLibrary(ctx: ExtensionContext): string[] {
  const seeded = seedThemes();
  if (seeded.failed.length > 0) {
    ctx.ui.notify(
      `theme: could not seed ${seeded.failed.join(", ")} - check disk permissions`,
      "warning",
    );
  }
  mirrorThemes(hostThemesDir());
  const { loaded, broken } = loadCollection();
  for (const failure of broken) {
    ctx.ui.notify(`theme: "${failure.name}" did not load - ${failure.reason}`, "warning");
  }
  return loaded.map((doc) => doc.name);
}

/** Keep the host's global choice; choose by terminal only when it is unavailable. */
function desiredTheme(current: string | undefined, available: readonly string[]): string {
  if (current !== undefined && available.includes(current)) return current;
  return selectTheme({
    depth: detectDepth(process.env),
    family: detectFamily(process.env),
    available,
  });
}

/** Apply a theme, saying what happened either way. Never falls back quietly. */
function applyTheme(ctx: ExtensionContext, name: string, announce: boolean): boolean {
  if (ctx.ui.theme.name === name) return true;
  const result = ctx.ui.setTheme(name);
  if (!result.success) {
    ctx.ui.notify(
      `theme: "${name}" did not load (${result.error ?? "unknown reason"}) - pick another with /theme`,
      "warning",
    );
    return false;
  }
  if (announce) ctx.ui.notify(`theme: applied ${name}`, "info");
  return true;
}

const BOARD_BINDINGS = [CURSOR_BINDING, COMMIT_BINDING, DISMISS_BINDING];

/** The picker's list, previewing whichever theme the cursor lands on. */
function themeBoard(
  items: SelectItem[],
  startIndex: number,
  onPreview: (name: string) => void,
  done: (chosen: string | undefined) => void,
): Component {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
  if (startIndex >= 0) list.setSelectedIndex(startIndex);
  list.onSelectionChange = (item): void => onPreview(item.value);
  list.onSelect = (item): void => done(item.value);
  list.onCancel = (): void => done(undefined);
  return list;
}

/** A centered board over the transcript; dismissing it restores the theme it opened on. */
async function openPicker(ctx: ExtensionContext, available: readonly string[]): Promise<void> {
  if (available.length === 0) {
    ctx.ui.notify(
      "theme: no theme loaded - reinstall or author one in the themes directory",
      "warning",
    );
    return;
  }
  const summary = summaries();
  const names = themePickerNames(available);
  const items: SelectItem[] = names.map((name) => ({
    value: name,
    label: name,
    description: summary.get(name) ?? "your own",
  }));
  const started = ctx.ui.theme.name ?? DEFAULT_THEME;
  const startedIdentity = migrateThemePreference(started).preference?.identity ?? started;
  const fg = boundTheme(ctx.ui.theme).fg;
  const chosen = await mountBoard<string | undefined>(
    ctx,
    (done, host) =>
      themeBoard(
        items,
        names.indexOf(startedIdentity),
        (name) => {
          if (ctx.ui.setTheme(name).success) host.requestRender();
        },
        done,
      ),
    { height: "centered", title: "theme", legend: legendLine(BOARD_BINDINGS, fg) },
  );
  if (chosen === undefined) {
    // Cancel has no side effects: undo the live preview.
    applyTheme(ctx, started, false);
    return;
  }
  applyTheme(ctx, chosen, true);
}

export default function (pi: ExtensionAPI): void {
  let available: string[] = [];

  pi.on("session_start", async (_event, ctx) => {
    available = installLibrary(ctx);
    applyTheme(ctx, desiredTheme(ctx.ui.theme.name, available), false);
  });

  pi.registerCommand("theme", {
    description: "Pick a theme, or apply one by name: /theme [<name>]",
    handler: async (args, ctx): Promise<void> => {
      if (available.length === 0) available = installLibrary(ctx);
      const wanted = args.trim();
      if (wanted === "") {
        await openPicker(ctx, available);
        return;
      }
      applyTheme(ctx, wanted, true);
    },
  });
}
