/**
 * check-boundaries — static boundary linter for the gate (T-324 + T-340).
 *
 * Enforces two design laws that were convention-only across the extension set,
 * plus one advisory. Pure line/regex scan — NO TypeScript compile — so it stays
 * well under the 5s gate budget. Run via `npm run check` (wired into the gate)
 * or directly with `npx tsx scripts/check-boundaries.ts`.
 *
 * Rules
 *   1. L1 imports (FAIL). An extension file may import only the core BARREL
 *      (`../../core/index.ts`) and Pi-host / npm packages. Any specifier that
 *      climbs out of the extension dir and is not the barrel is a violation:
 *        - `../../core/<file>.ts`  -> deep core import, skips the barrel
 *        - `../<other-ext>/...`    -> cross-extension import
 *      Carve-out: test files may import `../../test/harness.ts` (test infra).
 *   2. UI layer (FAIL, T-340). Outside `core/`, raw box-drawing characters
 *      (U+2500..U+257F) and manual width-fill math (`.repeat(...)` computed from
 *      `visibleWidth(...)`) are banned — the core tui layer owns frames/rules.
 *      Known pre-existing gaps are recorded in the allowlist file and skipped.
 *   3. Oversize (WARN only, never fails). Source files over 600 lines.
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
const IMPORT_FROM = /(?:^|\s)from\s*["']([^"']+)["']/u;
const IMPORT_SIDE_EFFECT = /^\s*import\s*["']([^"']+)["']/u;
const IMPORT_DYNAMIC = /\bimport\s*\(\s*["']([^"']+)["']/u;

// Climbing specifiers that are legitimately allowed from an extension file.
// `core/lazy.ts` is the ONE allowed deep core import: entry stubs (T-304) must
// stay dependency-light, and pulling the barrel would transpile all of core
// before the gate can skip a disabled extension.
const ALLOWED_CLIMB = new Set([
  "../../core/index.ts",
  "../../core/lazy.ts",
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
