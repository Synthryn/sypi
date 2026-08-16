import { builtinThemeIdentities, libraryThemes, loadCollection, seedThemes } from "./library.js";
/** Built-ins select by visual identity; user-authored files remain separate rows. */
export function themePickerNames(available) {
  const builtins = new Set(libraryThemes().map((spec) => spec.name));
  const identities = builtinThemeIdentities().filter((identity) => available.includes(identity));
  const custom = available.filter(
    (name) => !builtins.has(name) && !isLegacyLightThemeName(name) && !isRetiredThemeName(name),
  );
  return [...identities, ...custom].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
function isLegacyLightThemeName(name) {
  const identity = name.replace(/-(?:16|256)$/u, "");
  return (
    identity === "light" || identity.endsWith("-light") || identity.endsWith("-light-contrast")
  );
}
function isRetiredThemeName(name) {
  return name.replace(/-(?:16|256)$/u, "") === "synthryn-contrast";
}
/**
 * Put the library on disk for direct optional-command use. Interactive startup
 * owns the built-in collection and selected theme in coding-agent core.
 */
function installLibrary(ctx) {
  const seeded = seedThemes();
  if (seeded.failed.length > 0) {
    ctx.ui.notify(
      `theme: could not seed ${seeded.failed.join(", ")} - check disk permissions`,
      "warning",
    );
  }
  const { loaded, broken } = loadCollection();
  for (const failure of broken) {
    ctx.ui.notify(`theme: "${failure.name}" did not load - ${failure.reason}`, "warning");
  }
  return loaded.map((doc) => doc.name);
}
/** Apply a theme, saying what happened either way. Never falls back quietly. */
function applyTheme(ctx, name, announce) {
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
export default function (api) {
  let available = [];
  api.registerCommand("theme", {
    description: "open settings appearance, or apply one identity by name: /theme [<name>]",
    handler: async (args, ctx) => {
      if (available.length === 0) available = installLibrary(ctx);
      const wanted = args.trim();
      if (wanted === "") {
        ctx.ui.notify("theme: open /settings then choose appearance", "info");
        return;
      }
      applyTheme(ctx, wanted, true);
    },
  });
}
