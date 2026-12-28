#!/usr/bin/env node
// Picks the Vitest files a dev push can affect, or the full suite whenever it cannot tell.
//   node scripts/unit-selection.mjs --base <sha> --head <sha> --output <file> [--github-output <file>]
//   node scripts/unit-selection.mjs --full <reason> --output <file> [--github-output <file>]
// The selection is a reverse walk over every literal path a tracked file names (imports, fixture
// paths, `join(root, "a", "b")` segments, built `dist/` paths and the `sypi/*` package exports).
// Staging, master and the nightly run always take the full suite, so a path this walk misses
// surfaces within a day rather than never.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { compare, documentationPath } from "./affected-tests.mjs";

// Inputs every test sees without naming them: the graph cannot attribute their effect to a file.
const FULL = [
  [/^\.github\//u, "CI workflow"],
  [/^scripts\//u, "scripts: CI, test runner, build or packaging"],
  [/^catalog\//u, "plugin catalog"],
  [/^packages\/protocol\//u, "protocol contract"],
  [
    /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.nvmrc|\.node-version|\.tool-versions|mise\.toml)$/u,
    "dependency or toolchain manifest",
  ],
  [
    /(?:^|\/)tsconfig[^/]*\.json$|(?:^|\/)vitest[^/]*\.[cm]?[jt]s$|(?:^|\/)\.?(?:oxlintrc|oxfmtrc)[^/]*$/u,
    "build, test or lint configuration",
  ],
  [/(?:^|\/)(?:Cargo\.(?:toml|lock)|Dockerfile)$|\.(?:rs|node)$/u, "native or packaging input"],
];
const CODE = /\.(?:[cm]?[jt]sx?)$/u;
// The lanes of scripts/test-unit.mjs run Vitest files under tests/ and plugins/; `.mjs` files are
// node:test, and timing budgets (`.perf.test.`) run only on their own.
const VITEST =
  /^(?:tests|plugins)\/(?!.*\.perf\.test\.).*\.(?:test|spec)\.(?:[cm]?ts|tsx|c?js|jsx)$/u;
const NODE_TEST = /\.test\.mjs$/u;
const CONFIGS = ["vitest.base.ts", "vitest.config.ts", "apps/sypi/vitest.config.ts"];
const ROOTS = /^(?:apps|packages|plugins|tests|bench|scripts|catalog)\//u;
const EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".js",
  ".mjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
];
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/gu;
// `from "x"`, `import "x"` and `import("x")`: what running a file loads.
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\1/gu;
// Type-only imports vanish before a test runs; the check job's typecheck covers them on every push.
const TYPE_ONLY =
  /^\s*(?:import|export)\s+(?:type\s[^;]*?|\{(?:\s*type\s+[\w$]+(?:\s+as\s+[\w$]+)?\s*,?)+\s*\})\s*from\s*["'][^"'\n]+["'];?/gmu;
// Literal segments after a computed root, even when a computed name follows: `join(root, "tests",
// "fixtures", file)` names the whole fixtures directory.
const SEGMENTS = /\b(?:join|resolve)\(\s*[^,()"'`]+((?:,\s*["'][^"'\n]*["']\s*)+)(?=[,)])/gu;

// Files not added yet count too; files deleted from the worktree have nothing left to read.
const trackedFiles = (root) =>
  git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter((file) => file && existsSync(join(root, file)));

export function selectUnitTests(root, changes) {
  const reasons = [];
  const paths = [];
  for (const { status, path } of changes) {
    if (documentationPath(path)) continue;
    if (status !== "A" && status !== "M") reasons.push(`deleted or renamed: ${path}`);
    else if (FULL.some(([pattern]) => pattern.test(path)))
      reasons.push(`${FULL.find(([pattern]) => pattern.test(path))?.[1]}: ${path}`);
    else if (!ROOTS.test(path)) reasons.push(`outside the mapped source roots: ${path}`);
    else paths.push(path);
  }
  if (reasons.length > 0) return { scope: "full", reasons };

  const tracked = trackedFiles(root);
  const dependents = dependentsOf(root, tracked);
  const files = new Set();
  for (const path of paths) {
    const seen = new Set([path]);
    const queue = [path];
    let mapped = false;
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index];
      if (CONFIGS.includes(current)) reasons.push(`every test loads it (${current}): ${path}`);
      if (VITEST.test(current)) {
        files.add(current);
        mapped = true;
      } else if (NODE_TEST.test(current)) mapped = true;
      for (const next of dependents.get(current) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    }
    if (!mapped) reasons.push(`no test reaches it: ${path}`);
  }
  if (reasons.length > 0) return { scope: "full", reasons };
  return {
    scope: "affected",
    changed: paths.toSorted(compare),
    files: [...files].toSorted(compare),
  };
}

// Turns a path or specifier that a tracked file names into the tracked files it stands for.
function resolver(root, tracked) {
  const files = new Set(tracked);
  const directories = new Map();
  for (const file of tracked)
    for (let end = file.indexOf("/"); end !== -1; end = file.indexOf("/", end + 1)) {
      const directory = file.slice(0, end);
      if (!directories.has(directory)) directories.set(directory, []);
      directories.get(directory).push(file);
    }
  const exports = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).exports ?? {};
  const resolve = (path) => {
    const normal = posix.normalize(path);
    if (normal.startsWith("..") || normal.startsWith("/")) return [];
    for (const candidate of [
      ...EXTENSIONS.map((extension) => normal + extension),
      normal.replace(/\.js$/u, ".ts"),
      normal.replace(/\.js$/u, ".tsx"),
      normal.replace(/\.mjs$/u, ".mts"),
      normal.replace(/\.d\.ts$/u, ".ts"),
    ])
      if (files.has(candidate)) return [candidate];
    // A directory below a top-level root stands for everything in it (fixture trees, plugins).
    return normal.includes("/") ? (directories.get(normal) ?? []) : [];
  };
  return (file, spec) => {
    if (spec.startsWith("./") || spec.startsWith("../")) return resolve(join(dirname(file), spec));
    const built = spec.indexOf("dist/");
    if (built !== -1) return resolve(spec.slice(built + 5));
    const exported = /^(?:@synthryn\/)?sypi(\/.*)$/u.exec(spec)?.[1];
    if (exported !== undefined) {
      const target = exports[`.${exported}`]?.import;
      return typeof target === "string" ? resolve(target.replace(/^\.\/dist\//u, "")) : [];
    }
    return ROOTS.test(spec) ? resolve(spec) : [];
  };
}

/** The paths that none of the tests loads, directly or through other imports. */
export function notImported(root, tests, paths) {
  const targets = resolver(root, trackedFiles(root));
  const seen = new Set(tests);
  const queue = [...seen];
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index];
    if (!CODE.test(file)) continue;
    const source = readFileSync(join(root, file), "utf8").replace(TYPE_ONLY, "");
    for (const [, , spec] of source.matchAll(IMPORT))
      for (const next of targets(file, spec))
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
  }
  return paths.filter((path) => !seen.has(path));
}

// Maps every tracked file to the tracked files that name it.
function dependentsOf(root, tracked) {
  const targets = resolver(root, tracked);
  const dependents = new Map();
  for (const file of tracked) {
    if (!CODE.test(file)) continue;
    const text = readFileSync(join(root, file), "utf8").replace(TYPE_ONLY, "");
    const specs = [];
    for (const [, quote, body] of text.matchAll(LITERAL))
      // A template literal names at least the static path before its first substitution.
      specs.push(quote === "`" ? body.split("${")[0] : body);
    for (const [, args] of text.matchAll(SEGMENTS)) {
      const joined = [...args.matchAll(/["']([^"'\n]*)["']/gu)].map(([, part]) => part).join("/");
      specs.push(joined, `./${joined}`);
    }
    for (const spec of specs)
      for (const target of targets(file, spec)) {
        if (target === file) continue;
        if (!dependents.has(target)) dependents.set(target, new Set());
        dependents.get(target).add(file);
      }
  }
  return dependents;
}

function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

function changesBetween(root, base, head) {
  if (!/^[0-9a-f]{40}$/u.test(base) || /^0+$/u.test(base) || !/^[0-9a-f]{40}$/u.test(head))
    return undefined;
  const mergeBase = spawnSync("git", ["merge-base", base, head], { cwd: root, encoding: "utf8" });
  if (mergeBase.status !== 0) return undefined;
  const records = git(
    root,
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    mergeBase.stdout.trim(),
    head,
  )
    .split("\0")
    .filter(Boolean);
  const changes = [];
  for (let index = 0; index < records.length; index += 2)
    changes.push({ status: records[index], path: records[index + 1] });
  return changes;
}

function main(argv) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const output = option("--output");
  if (output === undefined) throw new Error("--output is required");
  const forced = option("--full");
  let selection;
  if (forced !== undefined) selection = { scope: "full", reasons: [forced] };
  else {
    const changes = changesBetween(root, option("--base") ?? "", option("--head") ?? "");
    selection =
      changes === undefined
        ? { scope: "full", reasons: ["no comparable base commit"] }
        : selectUnitTests(root, changes);
  }
  writeFileSync(output, `${JSON.stringify(selection, null, 2)}\n`);
  if (selection.scope === "full")
    console.log(`Full unit suite:\n  ${selection.reasons.join("\n  ")}`);
  else
    console.log(
      `Affected-only unit run: ${selection.files.length} test files for ${selection.changed.length} changed paths\n  ${selection.files.join("\n  ")}`,
    );
  const github = option("--github-output");
  if (github !== undefined)
    appendFileSync(
      github,
      `scope=${selection.scope}\ncount=${selection.files?.length ?? ""}\nfiles=${JSON.stringify(selection.files ?? [])}\n`,
    );
}

// Node reports the module by its real path; the command may be invoked through a symlink (/tmp on macOS).
if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2));
