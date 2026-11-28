import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";

export interface Command {
  /** What it does: build, test, lint, ... */
  readonly label: string;
  readonly command: string;
  /** Where it was found (a file name). */
  readonly source: string;
}
export interface Folder {
  readonly path: string;
  readonly note: string;
}
export interface Facts {
  readonly name: string;
  readonly summary: string;
  readonly stacks: readonly string[];
  readonly commands: readonly Command[];
  readonly layout: readonly Folder[];
  readonly conventions: readonly string[];
  /** Context files that exist, with their first lines. */
  readonly existing: readonly { path: string; excerpt: string }[];
}

interface Mut {
  name: string;
  summary: string;
  stacks: string[];
  commands: Command[];
  layout: Folder[];
  conventions: string[];
  existing: { path: string; excerpt: string }[];
}

const READ_LIMIT = 256 * 1024;
const read = (root: string, name: string): string | undefined => {
  try {
    const path = join(root, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > READ_LIMIT) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};
const json = (text: string | undefined): Record<string, unknown> | undefined => {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const has = (root: string, ...names: string[]) => names.some((n) => existsSync(join(root, n)));
const oneLine = (text: string, limit: number) => {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** Script and target names that matter most, in the order they are listed. */
const KNOWN = [
  "build",
  "dev",
  "start",
  "test",
  "lint",
  "typecheck",
  "check",
  "format",
  "fmt",
  "clean",
  "install",
];
const rank = (name: string) => {
  const at = KNOWN.findIndex(
    (k) => name === k || name.startsWith(`${k}:`) || name.startsWith(`${k}-`),
  );
  return at < 0 ? KNOWN.length : at;
};
const OTHER_COMMANDS = 6;
const KNOWN_LIMIT = 14;
const prioritised = (names: readonly string[]) => {
  const sorted = names.toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const known = sorted.filter((name) => rank(name) < KNOWN.length);
  return [
    ...known.slice(0, KNOWN_LIMIT),
    ...sorted.filter((name) => rank(name) >= KNOWN.length).slice(0, OTHER_COMMANDS),
  ];
};
const labelOf = (name: string) => name.replaceAll(/[:_-]+/gu, " ");

function node(root: string, facts: Mut) {
  const pkg = json(read(root, "package.json"));
  if (!pkg) return;
  const manager = has(root, "pnpm-lock.yaml", "pnpm-workspace.yaml")
    ? "pnpm"
    : has(root, "yarn.lock")
      ? "yarn"
      : has(root, "bun.lock", "bun.lockb")
        ? "bun"
        : "npm";
  facts.name ||= str(pkg["name"]);
  facts.summary ||= str(pkg["description"]);
  facts.stacks.push(has(root, "tsconfig.json") ? "TypeScript" : "JavaScript");
  const scripts = pkg["scripts"];
  if (scripts && typeof scripts === "object") {
    const lifecycle = /^(pre|post)|^(prepare|install|prepublishOnly)$/u;
    for (const name of prioritised(Object.keys(scripts).filter((n) => !lifecycle.test(n)))) {
      const run =
        manager === "yarn"
          ? `yarn ${name}`
          : manager === "npm"
            ? `npm run ${name}`
            : `${manager} run ${name}`;
      facts.commands.push({ label: labelOf(name), command: run, source: "package.json" });
    }
  }
  if (pkg["workspaces"] || has(root, "pnpm-workspace.yaml"))
    facts.conventions.push(
      `${manager} workspace: run a package's script from the root with a filter, or inside its folder`,
    );
  const engines = pkg["engines"];
  if (engines && typeof engines === "object" && str((engines as Record<string, unknown>)["node"]))
    facts.conventions.push(`Node ${str((engines as Record<string, unknown>)["node"])}`);
}

function rust(root: string, facts: Mut) {
  const text = read(root, "Cargo.toml");
  if (text === undefined) return;
  facts.stacks.push("Rust");
  facts.name ||= /^\s*name\s*=\s*"([^"]+)"/mu.exec(text)?.[1] ?? "";
  facts.summary ||= /^\s*description\s*=\s*"([^"]+)"/mu.exec(text)?.[1] ?? "";
  const workspace = /^\[workspace\]/mu.test(text);
  const all = workspace ? " --workspace" : "";
  const list: [string, string][] = [
    ["build", `cargo build${all}`],
    ["test", `cargo test${all}`],
    ["lint", `cargo clippy${all} --all-targets`],
    ["format", "cargo fmt --check"],
  ];
  for (const [label, command] of list)
    facts.commands.push({ label, command, source: "Cargo.toml" });
  if (workspace) facts.conventions.push("Cargo workspace: member crates are listed in Cargo.toml");
}

function python(root: string, facts: Mut) {
  const text = read(root, "pyproject.toml");
  if (text === undefined) return;
  facts.stacks.push("Python");
  facts.name ||= /^\s*name\s*=\s*"([^"]+)"/mu.exec(text)?.[1] ?? "";
  facts.summary ||= /^\s*description\s*=\s*"([^"]+)"/mu.exec(text)?.[1] ?? "";
  const run = has(root, "uv.lock")
    ? "uv run "
    : /^\[tool\.poetry\]/mu.test(text)
      ? "poetry run "
      : "";
  const tool = (name: string) => new RegExp(`^\\[tool\\.${name}[\\].]`, "mu").test(text);
  const list: [string, string][] = [];
  if (tool("pytest") || has(root, "pytest.ini", "tests")) list.push(["test", `${run}pytest`]);
  if (tool("ruff"))
    list.push(["lint", `${run}ruff check .`], ["format", `${run}ruff format --check .`]);
  if (tool("mypy")) list.push(["typecheck", `${run}mypy .`]);
  if (tool("black")) list.push(["format", `${run}black --check .`]);
  for (const [label, command] of list)
    facts.commands.push({ label, command, source: "pyproject.toml" });
  const length = /^\s*line-length\s*=\s*(\d+)/mu.exec(text)?.[1];
  if (length) facts.conventions.push(`Python line length ${length}`);
}

function go(root: string, facts: Mut) {
  const text = read(root, "go.mod");
  if (text === undefined) return;
  facts.stacks.push("Go");
  facts.name ||= /^module\s+(\S+)/mu.exec(text)?.[1] ?? "";
  for (const [label, command] of [
    ["build", "go build ./..."],
    ["test", "go test ./..."],
    ["lint", "go vet ./..."],
  ] as const)
    facts.commands.push({ label, command, source: "go.mod" });
}

function make(root: string, facts: Mut) {
  const text = read(root, "Makefile") ?? read(root, "makefile");
  if (text === undefined) return;
  const targets = [...text.matchAll(/^([A-Za-z][\w.-]*)\s*:(?![=:])/gmu)].map((m) => m[1] ?? "");
  for (const name of prioritised([...new Set(targets)]))
    facts.commands.push({ label: labelOf(name), command: `make ${name}`, source: "Makefile" });
}

const FORMATTERS: readonly [string[], string][] = [
  [
    [".prettierrc", ".prettierrc.json", ".prettierrc.js", "prettier.config.js"],
    "Prettier formats code",
  ],
  [[".oxfmtrc.json", ".oxfmtrc.jsonc"], "oxfmt formats code"],
  [["biome.json", "biome.jsonc"], "Biome lints and formats"],
  [[".oxlintrc.json"], "oxlint lints code"],
  [
    ["eslint.config.js", "eslint.config.mjs", "eslint.config.ts", ".eslintrc.json", ".eslintrc.js"],
    "ESLint lints code",
  ],
  [["rustfmt.toml", ".rustfmt.toml"], "rustfmt settings are in rustfmt.toml"],
  [["clippy.toml", ".clippy.toml"], "clippy settings are in clippy.toml"],
  [
    [".pre-commit-config.yaml"],
    "Pre-commit hooks are configured (.pre-commit-config.yaml); run them before committing",
  ],
  [
    ["commitlint.config.js", ".commitlintrc.json", ".commitlintrc.yml"],
    "Commit messages are checked by commitlint",
  ],
  [[".nvmrc", ".node-version"], "The Node version is pinned (.nvmrc / .node-version)"],
  [["rust-toolchain.toml", "rust-toolchain"], "The Rust toolchain is pinned (rust-toolchain.toml)"],
];

function conventions(root: string, facts: Mut) {
  const editor = read(root, ".editorconfig");
  if (editor !== undefined) {
    const style = /^\s*indent_style\s*=\s*(\w+)/mu.exec(editor)?.[1];
    const size = /^\s*indent_size\s*=\s*(\w+)/mu.exec(editor)?.[1];
    if (style)
      facts.conventions.push(`Indentation: ${style}${size ? ` (${size})` : ""} (.editorconfig)`);
  }
  for (const [files, text] of FORMATTERS) if (has(root, ...files)) facts.conventions.push(text);
  const ts = json(read(root, "tsconfig.json"))?.["compilerOptions"];
  if (ts && typeof ts === "object" && (ts as Record<string, unknown>)["strict"] === true)
    facts.conventions.push("TypeScript strict mode is on");
  if (existsSync(join(root, ".github/workflows")))
    facts.conventions.push("CI runs from .github/workflows; keep it green");
}

function layout(root: string, config: Configuration): Folder[] {
  const ignored = new Set(config.ignore);
  const out: Folder[] = [];
  const walk = (relative: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(root, relative), { withFileTypes: true });
    } catch {
      return;
    }
    const dirs = entries
      .filter(
        (e) =>
          e.isDirectory() && !e.isSymbolicLink() && !ignored.has(e.name) && !e.name.startsWith("."),
      )
      .map((e) => e.name)
      .toSorted((a, b) => a.localeCompare(b));
    for (const name of dirs) {
      if (out.length >= config.layoutEntries) return;
      const path = relative === "" ? name : `${relative}/${name}`;
      out.push({ path, note: note(join(root, path)) });
      if (depth < config.layoutDepth) walk(path, depth + 1);
    }
  };
  walk("", 1);
  return out;
}

/** A folder's own description: package or crate description, else the first prose line of its README. */
function note(dir: string): string {
  const own = str(json(read(dir, "package.json"))?.["description"]);
  if (own) return oneLine(own, 100);
  const crate = /^\s*description\s*=\s*"([^"]+)"/mu.exec(read(dir, "Cargo.toml") ?? "")?.[1];
  if (crate) return oneLine(crate, 100);
  const readme = read(dir, "README.md") ?? "";
  const line = readme.split("\n").find((l) => /^[A-Za-z]/u.test(l.trim()));
  return line ? oneLine(line, 100) : "";
}

export function analyze(root: string, config: Configuration): Facts {
  const facts: Mut = {
    name: "",
    summary: "",
    stacks: [],
    commands: [],
    layout: [],
    conventions: [],
    existing: [],
  };
  for (const step of [node, rust, python, go, make, conventions]) step(root, facts);
  facts.layout = layout(root, config);
  facts.existing = config.contextFiles.flatMap((path) => {
    const text = read(root, path);
    return text === undefined
      ? []
      : [{ path, excerpt: text.split("\n").slice(0, 12).join("\n").slice(0, 800) }];
  });
  facts.stacks = [...new Set(facts.stacks)];
  facts.conventions = [...new Set(facts.conventions)];
  const seen = new Set<string>();
  facts.commands = facts.commands.filter(({ command }) => !seen.has(command) && seen.add(command));
  return facts;
}
