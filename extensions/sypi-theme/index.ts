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
import { agentDir } from "../../core/paths.ts";
import {
  builtinThemeIdentities,
  detectDepth,
  detectFamily,
  libraryThemes,
  loadCollection,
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

export default function (pi: ExtensionAPI): void {
  let available: string[] = [];

  pi.on("session_start", async (_event, ctx) => {
    available = installLibrary(ctx);
    applyTheme(ctx, desiredTheme(ctx.ui.theme.name, available), false);
  });

  pi.registerCommand("theme", {
    description: "Open Settings Appearance, or apply one identity by name: /theme [<name>]",
    handler: async (args, ctx): Promise<void> => {
      if (available.length === 0) available = installLibrary(ctx);
      const wanted = args.trim();
      if (wanted === "") {
        ctx.ui.notify("theme: open /settings then choose Appearance", "info");
        return;
      }
      applyTheme(ctx, wanted, true);
    },
  });
}
