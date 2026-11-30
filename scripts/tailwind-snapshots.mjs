// Build step: the precompiled Tailwind stylesheet of the default theme, named after its key, so the
// client starts without compiling Tailwind (apps/sypi/src/theme/snapshot.ts loads the match). Every
// theme's sheet holds the same ~12k class tokens (~300 KB), so shipping all 50 cost ~15 MB; any
// other theme compiles once at its first start and is cached under the user's home instead.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileTailwindSnapshot } from "sytui";

// A string literal's whitespace-separated words that could be a Tailwind class. Over-collecting is
// harmless (a word that is no class is recorded as "no CSS"); a missed class only costs the
// worker round trip at start.
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n]){1,600})\1/gu;
const CLASS_LIKE = /^[-!@[a-zA-Z0-9][^\s"'`;,{}=<>]{0,80}$/u;

function classesIn(directory) {
  const found = new Set();
  for (const name of readdirSync(directory, { recursive: true })) {
    if (!name.endsWith(".js")) continue;
    for (const [, , text] of readFileSync(join(directory, name), "utf8").matchAll(LITERAL)) {
      for (const word of text.split(/\s+/u)) if (CLASS_LIKE.test(word)) found.add(word);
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
  ] = await Promise.all([
    load("theme/themes/builtin.js"),
    load("theme/registry.js"),
    load("theme/css.js"),
    load("shell/shell-classes.js"),
    load("testing/settings.js"),
  ]);
  const sytuiDirectory = dirname(fileURLToPath(import.meta.resolve("sytui")));
  // The default layout's numbers are part of the first frame but not of any string literal.
  const classes = [
    ...new Set([
      ...classesIn(clientDirectory),
      ...classesIn(sytuiDirectory),
      ...shell.layoutClasses(
        tests.testConfig().layout,
        tests.testConfig().ask.minRows,
        tests.testConfig().ask.maxRows,
        tests.testConfig().pluginViews.maxRows,
      ),
    ]),
  ];
  const out = join(clientDirectory, "tailwind");
  mkdirSync(out, { recursive: true });
  const theme = buildCatalog(builtinThemes()).get(DEFAULT_THEME_ID);
  if (theme === undefined) throw new Error(`no built-in theme ${DEFAULT_THEME_ID}`);
  const css = tailwindThemeCss(applyOverrides(theme, {}));
  const snapshot = await compileTailwindSnapshot({ theme: css }, classes);
  writeFileSync(join(out, `${snapshot.key}.json`), JSON.stringify(snapshot));
}
