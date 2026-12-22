// Build step: the precompiled Tailwind stylesheet of the default theme, named after its key, so the
// client starts without compiling Tailwind (apps/sypi/src/theme/snapshot.ts loads the match). Every
// theme's sheet holds the same ~12k class tokens (~300 KB), so shipping all 50 cost ~15 MB; any
// other theme compiles once at its first start and is cached under the user's home instead.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileTailwindSnapshot } from "@synthryn/sytui";

// A string literal's words that could be a Tailwind class. Over-collecting is harmless (a word
// that is no class is recorded as "no CSS"); a missed class starts the Tailwind worker thread at
// the first frame that draws it. An empty literal must match too, or `x === "" ? "a" : "b"` pairs
// the wrong quotes and loses `a`. A template's `${…}` keeps the quoted literals inside it
// (`${touch ? "flex" : "grid grid-cols-2"}`), so quotes and braces split words as well.
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n]){0,600})\1/gu;
const WORD_BREAK = /[\s"'`{}]+|\$\{/u;
// Arbitrary values may hold commas: `bg-[color-mix(in_srgb,var(--a)_70%,var(--b))]`.
const CLASS_LIKE = /^[-!@[a-zA-Z0-9][^\s"'`;{}=<>]{0,200}$/u;

/** The class-like words of the string literals in every `.js` file under `directory`. */
export function classesIn(directory) {
  const found = new Set();
  for (const name of readdirSync(directory, { recursive: true })) {
    if (!name.endsWith(".js")) continue;
    for (const [, , text] of readFileSync(join(directory, name), "utf8").matchAll(LITERAL)) {
      for (const word of text.split(WORD_BREAK)) if (CLASS_LIKE.test(word)) found.add(word);
    }
  }
  return found;
}

/** Writes `<key>.json` for the default theme into `<clientDirectory>/tailwind`. */
export async function writeTailwindSnapshots({ clientDirectory, moduleDirectory }) {
  const load = (path) => import(pathToFileURL(join(moduleDirectory, path)).href);
  const [
    { builtinThemes, DEFAULT_THEME_ID },
    { applyOverrides, buildCatalog },
    { tailwindThemeCss },
    shell,
    tests,
    { metricsFor },
  ] = await Promise.all([
    load("theme/themes/builtin.js"),
    load("theme/registry.js"),
    load("theme/css.js"),
    load("shell/shell-classes.js"),
    load("testing/settings.js"),
    load("ui/metrics.js"),
  ]);
  const config = tests.testConfig();
  const sytuiDirectory = dirname(fileURLToPath(import.meta.resolve("@synthryn/sytui")));
  // The default layout's numbers and a control's minimum width (wide window and phone) are part
  // of the first frame but not of any string literal.
  const found = new Set([
    ...classesIn(clientDirectory),
    ...classesIn(sytuiDirectory),
    ...shell.layoutClasses(
      config.layout,
      config.ask.minRows,
      config.ask.maxRows,
      config.pluginViews.maxRows,
    ),
    ...[200, 1].map((columns) => `min-w-[${metricsFor(config, columns, 60).minColumns}ch]`),
  ]);
  // A rounded fill draws its caps and corners in its own colour (ui/rounded.tsx): `bg-x` or
  // `border-x` becomes `text-x`.
  const tones = [...found].flatMap((word) => /^(?:bg|border)-(.+)$/u.exec(word)?.slice(1) ?? []);
  const classes = [...new Set([...found, ...tones.map((tone) => `text-${tone}`)])];
  const out = join(clientDirectory, "tailwind");
  mkdirSync(out, { recursive: true });
  const theme = buildCatalog(builtinThemes()).get(DEFAULT_THEME_ID);
  if (theme === undefined) throw new Error(`no built-in theme ${DEFAULT_THEME_ID}`);
  const css = tailwindThemeCss(applyOverrides(theme, {}));
  const snapshot = await compileTailwindSnapshot({ theme: css }, classes);
  writeFileSync(join(out, `${snapshot.key}.json`), JSON.stringify(snapshot));
}
