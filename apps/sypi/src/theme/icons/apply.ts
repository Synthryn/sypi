import type { SypiConfig } from "../../config/schema.ts";
import type { Theme } from "../tokens.ts";
import { BUILTIN_ICON_PACKS } from "./packs.ts";
import { ICON_KEYS, isThemeIcon, UNICODE_ICONS, type IconPack } from "./table.ts";

/** Whether the locale draws more than ASCII: POSIX takes the first set of these; Windows has none. */
const utf8Locale = (env: NodeJS.ProcessEnv): boolean =>
  process.platform === "win32" ||
  /utf-?8/iu.test(env["LC_ALL"] || env["LC_CTYPE"] || env["LANG"] || "");

const packOf = (id: string, packs: readonly IconPack[]): IconPack | undefined =>
  [...BUILTIN_ICON_PACKS, ...packs].findLast((pack) => pack.id === id);

const read = (root: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], root);

function write<T>(root: T, path: readonly string[], value: string): T {
  const [head, ...rest] = path;
  if (head === undefined) return value as T;
  const node = root as Record<string, unknown>;
  return { ...node, [head]: write(node[head], rest, value) } as T;
}

/**
 * The theme and settings with every glyph of the chosen pack drawn. A glyph the pack lacks stays
 * as it is (the unicode one); a glyph the user set in its own setting, or that the theme sets,
 * is kept; a per-icon override always wins. `config.icons` is the table views without a setting
 * of their own (file glyphs) read.
 */
export function applyIconPack(
  theme: Theme,
  config: SypiConfig,
  userPacks: readonly IconPack[],
  env: NodeJS.ProcessEnv = process.env,
): { readonly theme: Theme; readonly config: SypiConfig } {
  const { icons: selected, iconOverrides, ascii } = config.appearance;
  // ASCII mode always resolves through the complete built-in ASCII pack so no glyph falls back to `?`.
  const automatic = utf8Locale(env) ? "unicode" : "ascii";
  const id = ascii ? "ascii" : selected === "auto" ? automatic : selected;
  const pack = packOf(id, userPacks)?.icons ?? {};
  if (Object.keys(pack).length === 0 && Object.keys(iconOverrides).length === 0) {
    return { theme, config };
  }
  const table: Record<string, string> = { ...UNICODE_ICONS };
  let nextTheme = theme;
  let nextConfig = config;
  for (const key of ICON_KEYS) {
    const path = key.split(".");
    // A glyph with no setting of its own (file glyphs) is only in the table.
    const extra = path.length === 1 && !isThemeIcon(key);
    const current = extra ? undefined : isThemeIcon(key) ? theme.icons[key] : read(config, path);
    const chosen =
      iconOverrides[key] ?? (extra || current === UNICODE_ICONS[key] ? pack[key] : undefined);
    table[key] = chosen ?? (typeof current === "string" ? current : (UNICODE_ICONS[key] ?? ""));
    if (chosen === undefined || chosen === current || extra) continue;
    if (isThemeIcon(key))
      nextTheme = { ...nextTheme, icons: { ...nextTheme.icons, [key]: chosen } };
    else if (typeof current === "string") nextConfig = write(nextConfig, path, chosen);
  }
  return { theme: nextTheme, config: { ...nextConfig, icons: table } };
}
