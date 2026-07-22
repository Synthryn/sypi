/**
 * check-boundaries — static boundary linter for the gate.
 *
 * Enforces three design/safety laws that were convention-only across the
 * extension set, plus one advisory. Pure line/regex scan — NO TypeScript
 * compile — so it stays well under the 5s gate budget. Run via `npm run check`
 * (wired into the gate) or directly with `npx tsx scripts/check-boundaries.ts`.
 *
 * Rules
 *   1. L1 imports (FAIL). An extension file may import only the core BARREL
 *      (`../../core/index.ts`) and Pi-host / npm packages. Any specifier that
 *      climbs out of the extension dir and is not the barrel is a violation:
 *        - `../../core/<file>.ts`  -> deep core import, skips the barrel
 *        - `../<other-ext>/...`    -> cross-extension import
 *      Carve-out: test files may import `../../test/harness.ts` (test infra).
 *   2. UI layer (FAIL). Outside `core/`, raw box-drawing characters
 *      (U+2500..U+257F) and manual width-fill math (`.repeat(...)` computed from
 *      `visibleWidth(...)`) are banned — the core tui layer owns frames/rules.
 *      Known pre-existing gaps are recorded in the allowlist file and skipped.
 *   3. Theme binding (FAIL). A raw `Theme`'s `fg`/`bg`/`bold` are METHODS
 *      that read `this`. Passing one as a BARE VALUE — `renderSpans(x, theme.fg)`,
 *      `{ fg: theme.fg }`, `mountBoard(..., theme.bold)` — loses `this`, and the
 *      moment a core/tui component calls it standalone it crashes on
 *      `this.fgColors` (an app-fatal, ships past the gate, dies in a user's
 *      terminal — the exact ask-crash of commit 93f36a3). `boundTheme(theme).fg`
 *      is the canonical fix. Flag a bare `<ident>.fg/.bg/.bold` (NOT called)
 *      where the ident ends in `theme`/`Theme`. The runtime backstop lives in
 *      test/core/tui-span.test.ts; this is the static ratchet.
 *   4. Oversize (WARN only, never fails). Source files over 600 lines.
 *
 * Precision tradeoffs (regex, not an AST — documented deliberately):
 *   - Imports are matched per line (`from "x"`, `import("x")`, `import "x"`);
 *     every real import here is single-line, so line numbers are exact. A string
 *     literal that merely contains the text `from "..."` could false-positive;
 *     none exist today.
 *   - Box-drawing skips lines whose first non-space chars are a line/block
 *     comment marker (slash-slash, slash-star, star). This drops the ubiquitous
 *     comment-divider rules and JSDoc frame art, which are not rendered output.
 *     A box-drawing char in a TRAILING comment on a code line would
 *     false-positive; none exist today.
 *   - Width-math flags a line carrying both `.repeat(` and `visibleWidth`, the
 *     signature of manual pad/fill. `visibleWidth` is a UI-layer helper, so this
 *     is specific; plain `"x".repeat(n)` (indentation, non-UI) is not flagged.
 *   - Theme binding tightens to false-positive-zero on this repo, deliberately
 *     accepting some false-NEGATIVES (a runtime test backstops the miss):
 *       · IDENT NAMING. Only idents ending in `theme`/`Theme` (`theme`,
 *         `ctx.ui.theme`, `myTheme`) are flagged — the codebase convention where
 *         a name ending in `theme` holds a RAW `Theme`. `style`/`*Style` are
 *         POINTEDLY EXCLUDED: convention names the already-bound `BoundTheme`
 *         `style` (jardopi-ask, jardopi-tasks board, core/markdown), so bare
 *         `style.fg` is SAFE — including it would false-positive on real code
 *         (`{ fg: style.fg }` in jardopi-ask). A raw theme bound into a var not
 *         named `*theme` (e.g. `const t = ctx.ui.theme; f(t.fg)`) is missed —
 *         accepted; the convention is strong and the runtime test catches it.
 *       · CALL vs VALUE. `.fg`/`.bg`/`.bold` immediately followed by `(` is a
 *         method call (`theme.fg(role, text)`) and SAFE — never flagged. Only a
 *         bare reference-as-value trips. `\b` before the lookahead also spares
 *         member reads like `theme.fgColors` (not one of the three methods).
 *       · ALREADY BOUND. `boundTheme(theme).fg` reads `.fg` off the call RESULT
 *         (`).fg`), not off a bare `theme.` — so it never matches. The fix seam
 *         itself, `core/tui/span.ts`, is skipped outright.
 *       · COMMENTS/STRINGS. Comment-leading lines are skipped (the docs are full
 *         of `theme.fg` prose). A `theme.fg` inside a TRAILING comment or a
 *         string literal on a code line would false-positive; none exist today.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = join(ROOT, "extensions");
const CORE_DIR = join(ROOT, "core");
const OVERSIZE_LINES = 600;

// Box-drawing block U+2500..U+257F, built from an escaped-backslash string so
// THIS file never contains a literal box-drawing glyph (never trips its own rule).
const BOX_DRAWING = new RegExp("[\\u2500-\\u257f]", "u");
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*\/|\*)/u;

// Crash-class theme binding. A bare `<ident>.fg/.bg/.bold` where the
// ident ends in `theme`/`Theme` and is NOT immediately called. Leading lookbehind
// pins a real identifier boundary (so `ctx.ui.theme.fg` matches on `theme`, and
// `boundTheme(theme).fg` does not — its `.fg` follows `)`, not `theme.`). The
// `\b` after the method name spares `.fgColors`; the negative lookahead spares
// method calls `theme.fg(...)`. See the header for the full precision rationale.
const BARE_THEME = /(?<![A-Za-z0-9_$])[A-Za-z0-9_$]*[Tt]heme\.(?:fg|bg|bold)\b(?!\s*\()/u;
// The fix seam itself defines/returns the raw methods — never flag it.
const THEME_BINDING_SKIP = "core/tui/span.ts";
const IMPORT_FROM = /(?:^|\s)from\s*["']([^"']+)["']/u;
const IMPORT_SIDE_EFFECT = /^\s*import\s*["']([^"']+)["']/u;
const IMPORT_DYNAMIC = /\bimport\s*\(\s*["']([^"']+)["']/u;

// Climbing specifiers that are legitimately allowed from an extension file.
// `core/lazy.ts` is allowed deep: entry stubs must stay dependency-light, and
// pulling the barrel would transpile all of core before the gate can skip a
// disabled extension. The heavy leaf modules (T-351) are allowed deep for the
// same transpile reason in reverse: the barrel re-exports them `export type *`
// only (erased at runtime), so an extension that needs one of their VALUES
// imports that module directly and pays its transpile cost alone — every
// other extension imports the light barrel and never evals them. The heavy
// tui components (T-357) extend the same pattern one tier down: the tui
// barrel re-exports them `export type *` only, so their few value consumers
// deep-import the component module directly.
const ALLOWED_CLIMB = new Set([
  "../../core/index.ts",
  "../../core/lazy.ts",
  "../../core/bounder.ts",
  "../../core/credentials.ts",
  "../../core/gate.ts",
  "../../core/llm-child.ts",
  "../../core/markdown.ts",
  "../../core/oauth-code.ts",
  "../../core/oauth-device.ts",
  "../../core/secrets.ts",
  "../../core/tui/collapsible.ts",
  "../../core/tui/diff.ts",
  "../../core/tui/form.ts",
  "../../core/tui/progress.ts",
  "../../core/tui/scroll.ts",
  "../../core/tui/segment.ts",
  "../../core/tui/table.ts",
  "../../core/tui/tabs.ts",
  "../../test/harness.ts",
]);

type Allowlist = {
  boxDrawing: Record<string, string>;
  widthMath: Record<string, string>;
};

type Violation = { file: string; line: number; message: string };

function asStringMap(v: unknown): Record<string, string> {
  return v && typeof v === "object" ? (v as Record<string, string>) : {};
}

function loadAllowlist(): Allowlist {
  const raw = readFileSync(join(ROOT, "scripts/check-boundaries-allowlist.json"), "utf8");
  const parsed = JSON.parse(raw) as { boxDrawing?: unknown; widthMath?: unknown };
  return { boxDrawing: asStringMap(parsed.boxDrawing), widthMath: asStringMap(parsed.widthMath) };
}

function ruleGroup(v: Violation): string {
  return v.message.startsWith("deep core") || v.message.startsWith("cross-extension")
    ? "L1 imports"
    : v.message.startsWith("crash-class")
      ? "theme-binding (T-347)"
      : v.message.startsWith("raw box-drawing")
        ? "box-drawing (T-340)"
        : "width-math (T-340)";
}

function byFileLine(a: Violation, b: Violation): number {
  return a.file.localeCompare(b.file) || a.line - b.line;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") {
        continue;
      }
      out.push(...walk(full));
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function rel(file: string): string {
  return relative(ROOT, file).split("\\").join("/");
}

function extractSpecifier(line: string): string | undefined {
  const m = IMPORT_SIDE_EFFECT.exec(line) ?? IMPORT_DYNAMIC.exec(line) ?? IMPORT_FROM.exec(line);
  return m?.[1];
}

function checkL1(file: string, lines: string[], out: Violation[]): void {
  const relPath = rel(file);
  lines.forEach((line, i) => {
    const spec = extractSpecifier(line);
    if (spec === undefined || !spec.startsWith("..") || ALLOWED_CLIMB.has(spec)) {
      return;
    }
    const kind = spec.startsWith("../../core/")
      ? `deep core import (skips the barrel) — import from "../../core/index.ts" instead`
      : `cross-extension import — an extension may import only "../../core/index.ts" (L1)`;
    out.push({ file: relPath, line: i + 1, message: `${kind}: "${spec}"` });
  });
}

function checkUi(file: string, lines: string[], allow: Allowlist, out: Violation[]): void {
  const relPath = rel(file);
  const boxOk = relPath in allow.boxDrawing;
  const widthOk = relPath in allow.widthMath;
  if (boxOk && widthOk) {
    return;
  }
  lines.forEach((line, i) => {
    if (!boxOk && BOX_DRAWING.test(line) && !COMMENT_LINE.test(line)) {
      out.push({
        file: relPath,
        line: i + 1,
        message: "raw box-drawing char — use the core tui layer (frame/rule) instead (T-340)",
      });
    }
    if (!widthOk && line.includes(".repeat(") && line.includes("visibleWidth")) {
      out.push({
        file: relPath,
        line: i + 1,
        message:
          "manual width-fill math (.repeat + visibleWidth) — use the core tui layer instead (T-340)",
      });
    }
  });
}

/**
 * Rule 3: a bare theme paint/weight method passed as a value crashes
 * when a core/tui component later calls it standalone (`this` lost →
 * `this.fgColors`). Flag `<*theme>.fg/.bg/.bold` when NOT immediately called;
 * the fix is `boundTheme(theme).fg`. Comment-leading lines and the fix seam
 * (`core/tui/span.ts`) are skipped. See the header for precision tradeoffs.
 */
function checkThemeBinding(file: string, lines: string[], out: Violation[]): void {
  const relPath = rel(file);
  if (relPath === THEME_BINDING_SKIP) {
    return;
  }
  lines.forEach((line, i) => {
    if (COMMENT_LINE.test(line) || !BARE_THEME.test(line)) {
      return;
    }
    out.push({
      file: relPath,
      line: i + 1,
      message:
        "crash-class: bare theme method as value (theme.fg/.bg/.bold reads `this`) — pass boundTheme(theme).fg into core/tui, never a bare theme.fg (T-347)",
    });
  });
}

function main(): void {
  const allow = loadAllowlist();
  const extFiles = walk(EXT_DIR).filter((f) => !f.endsWith("/test.ts") && !f.endsWith("\\test.ts"));
  const coreFiles = walk(CORE_DIR).filter(
    (f) => !f.endsWith("/test.ts") && !f.endsWith("\\test.ts"),
  );

  const failures: Violation[] = [];
  const warnings: Violation[] = [];

  for (const file of extFiles) {
    const lines = readFileSync(file, "utf8").split("\n");
    checkL1(file, lines, failures);
    checkUi(file, lines, allow, failures);
    checkThemeBinding(file, lines, failures);
  }

  // Theme binding also applies inside core — a core caller can pass a
  // bare theme method into another core/tui component just as fatally.
  for (const file of coreFiles) {
    checkThemeBinding(file, readFileSync(file, "utf8").split("\n"), failures);
  }

  // Oversize advisory (extensions + core), WARN only.
  for (const file of [...extFiles, ...coreFiles]) {
    const count = readFileSync(file, "utf8").split("\n").length;
    if (count > OVERSIZE_LINES) {
      warnings.push({
        file: rel(file),
        line: count,
        message: `oversize: ${count} lines (> ${OVERSIZE_LINES})`,
      });
    }
  }

  // Stale-allowlist advisory: an entry whose file no longer has a matching site
  // should be pruned (the extension has migrated). WARN only — never fails.
  for (const [scope, map] of [
    ["boxDrawing", allow.boxDrawing],
    ["widthMath", allow.widthMath],
  ] as const) {
    for (const relPath of Object.keys(map)) {
      const abs = join(ROOT, relPath);
      let live = false;
      try {
        const lines = readFileSync(abs, "utf8").split("\n");
        live = lines.some((line) =>
          scope === "boxDrawing"
            ? BOX_DRAWING.test(line) && !COMMENT_LINE.test(line)
            : line.includes(".repeat(") && line.includes("visibleWidth"),
        );
      } catch {
        live = false;
      }
      if (!live) {
        warnings.push({
          file: relPath,
          line: 0,
          message: `stale allowlist entry (${scope}) — no matching site; remove it`,
        });
      }
    }
  }

  if (failures.length > 0) {
    console.error(`\ncheck-boundaries: ${failures.length} violation(s)\n`);
    const groups = new Map<string, Violation[]>();
    for (const v of failures) {
      const g = groups.get(ruleGroup(v)) ?? [];
      g.push(v);
      groups.set(ruleGroup(v), g);
    }
    for (const [group, vs] of groups) {
      console.error(`  [${group}]`);
      for (const v of vs.toSorted(byFileLine)) {
        console.error(`    ${v.file}:${v.line}  ${v.message}`);
      }
      console.error("");
    }
  }

  if (warnings.length > 0) {
    console.error(`check-boundaries: ${warnings.length} advisory warning(s) (non-fatal)`);
    for (const v of warnings.toSorted(byFileLine)) {
      console.error(`    WARN ${v.file}${v.line > 0 ? `:${v.line}` : ""}  ${v.message}`);
    }
    console.error("");
  }

  if (failures.length > 0) {
    process.exit(1);
  }
  console.log("check-boundaries: ok");
}

main();
