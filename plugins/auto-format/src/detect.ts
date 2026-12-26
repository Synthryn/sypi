import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { globMatcher, type Settings } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = [
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/opt/homebrew/bin",
  "/usr/local/go/bin",
  join(homedir(), ".cargo/bin"),
].join(delimiter);

export interface Plan {
  /** The program and its arguments, with the file as the last or `{file}` argument already filled in. */
  readonly argv: readonly string[];
  /** A short name for people: the program's base name. */
  readonly tool: string;
  readonly source: "mapping" | "detected";
}

export type Choice =
  | { readonly kind: "run"; readonly plan: Plan }
  | { readonly kind: "skip"; readonly why: string };

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Not the project's own programs: a relative entry, or a `node_modules` folder inside the workspace. */
export const outsideProject = (dir: string, root: string): boolean => {
  if (!isAbsolute(dir)) return false;
  const inner = relative(root, dir);
  return inner.startsWith(`..${sep}`) || !inner.split(sep).includes("node_modules");
};

/** The directories from `file`'s folder up to `root`, nearest first. */
function ancestors(file: string, root: string): string[] {
  const dirs: string[] = [];
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    dirs.push(dir);
    if (dir === root || dirname(dir) === dir) break;
  }
  return dirs;
}

/** Where to find an executable: the project's own `node_modules/.bin` first when preferred, then PATH. */
function findExecutable(
  name: string,
  file: string,
  root: string,
  preferLocal: boolean,
  search: string,
): string | undefined {
  if (isAbsolute(name) || name.includes("/")) {
    const path = resolve(root, name);
    return runnable(path) ? path : undefined;
  }
  const local = preferLocal
    ? ancestors(file, root).map((dir) => join(dir, "node_modules/.bin"))
    : [];
  for (const directory of [...local, ...search.split(delimiter).filter(Boolean)]) {
    const candidate = join(directory, name);
    if (runnable(candidate)) return candidate;
  }
  return undefined;
}

const text = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** The nearest folder from `file` up to `root` for which `match` holds. */
function nearest(file: string, root: string, match: (dir: string) => boolean): string | undefined {
  return ancestors(file, root).find(match);
}

const has = (dir: string, names: readonly string[]) =>
  names.some((name) => existsSync(join(dir, name)));
const PRETTIER_RC = [
  ".prettierrc",
  ...["json", "json5", "yaml", "yml", "toml", "js", "cjs", "mjs", "ts", "cts", "mts"].map(
    (ext) => `.prettierrc.${ext}`,
  ),
  ...["js", "cjs", "mjs", "ts", "cts", "mts"].map((ext) => `prettier.config.${ext}`),
];
function packageNamesPrettier(dir: string): boolean {
  try {
    const manifest: unknown = JSON.parse(text(join(dir, "package.json")) || "{}");
    return typeof manifest === "object" && manifest !== null && "prettier" in manifest;
  } catch {
    return false;
  }
}
const usesPrettier = (dir: string) => has(dir, PRETTIER_RC) || packageNamesPrettier(dir);

const BIOME = /\.(?:[cm]?[jt]sx?|jsonc?|css)$/u;
const WEB = /\.(?:[cm]?[jt]sx?|jsonc?|json5|css|scss|less|html?|vue|md|mdx|ya?ml|graphql)$/u;
const C_FAMILY = /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|m|mm|cu)$/u;

interface Candidate {
  readonly tool: string;
  readonly args: (file: string) => readonly string[];
}

/**
 * Whether the configuration a detected formatter would read can make it run code from the project:
 * a Prettier script, plugin or shared config, or a Rust toolchain given as a folder.
 */
function runsProjectCode(tool: string, file: string, root: string): boolean {
  if (tool === "rustfmt")
    return ancestors(file, root).some((dir) =>
      /^\s*path\s*=/mu.test(
        text(join(dir, "rust-toolchain.toml")) + text(join(dir, "rust-toolchain")),
      ),
    );
  if (tool !== "prettier") return false;
  const dir = nearest(file, root, usesPrettier) ?? root;
  if (PRETTIER_RC.some((name) => /\.[cm]?[jt]s$/u.test(name) && has(dir, [name]))) return true;
  if (PRETTIER_RC.some((name) => /plugins/u.test(text(join(dir, name))))) return true;
  if (!packageNamesPrettier(dir)) return false;
  const { prettier } = JSON.parse(text(join(dir, "package.json"))) as { prettier: unknown };
  return typeof prettier !== "object" || /plugins/u.test(JSON.stringify(prettier));
}

/** The formatter the project's own configuration names for this file, if any. */
function configured(file: string, root: string): Candidate | undefined {
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (WEB.test(name)) {
    const found = nearest(
      file,
      root,
      (dir) =>
        has(dir, ["biome.json", "biome.jsonc", ".oxfmtrc.json", ".oxfmtrc.jsonc"]) ||
        usesPrettier(dir),
    );
    if (found !== undefined) {
      if (has(found, ["biome.json", "biome.jsonc"]) && BIOME.test(name))
        return { tool: "biome", args: (f) => ["format", "--write", f] };
      if (has(found, [".oxfmtrc.json", ".oxfmtrc.jsonc"]))
        return { tool: "oxfmt", args: (f) => ["--write", f] };
      if (usesPrettier(found)) return { tool: "prettier", args: (f) => ["--write", f] };
    }
    return undefined;
  }
  if (name.endsWith(".py")) {
    const found = nearest(file, root, (dir) => {
      const project = text(join(dir, "pyproject.toml"));
      return has(dir, ["ruff.toml", ".ruff.toml"]) || /^\[tool\.(?:ruff|black)\b/mu.test(project);
    });
    if (found === undefined) return undefined;
    const project = text(join(found, "pyproject.toml"));
    return has(found, ["ruff.toml", ".ruff.toml"]) || /^\[tool\.ruff\b/mu.test(project)
      ? { tool: "ruff", args: (f) => ["format", f] }
      : { tool: "black", args: (f) => ["-q", f] };
  }
  if (name.endsWith(".rs")) {
    const found = nearest(file, root, (dir) =>
      has(dir, ["Cargo.toml", "rustfmt.toml", ".rustfmt.toml"]),
    );
    if (found === undefined) return undefined;
    const own = /^\s*edition\s*=/mu.test(
      text(join(found, "rustfmt.toml")) + text(join(found, ".rustfmt.toml")),
    );
    const edition =
      /^\s*edition\s*=\s*"(\d{4})"/mu.exec(text(join(found, "Cargo.toml")))?.[1] ?? "2021";
    return { tool: "rustfmt", args: (f) => (own ? [f] : ["--edition", edition, f]) };
  }
  if (name.endsWith(".go"))
    return nearest(file, root, (dir) => has(dir, ["go.mod", "go.work"])) === undefined
      ? undefined
      : { tool: "gofmt", args: (f) => ["-w", f] };
  if (C_FAMILY.test(name))
    return nearest(file, root, (dir) => has(dir, [".clang-format", "_clang-format"])) === undefined
      ? undefined
      : { tool: "clang-format", args: (f) => ["-i", f] };
  return undefined;
}

/** `argv` with `{file}` filled in, or the file appended when no argument names it. */
const withFile = (argv: readonly string[], file: string): string[] =>
  argv.some((part) => part.includes("{file}"))
    ? argv.map((part) => part.replaceAll("{file}", file))
    : [...argv, file];

/**
 * How to format `file` (absolute, inside `root`): the first mapping glob that matches, else the
 * formatter the project's configuration names. A formatter that is not installed is a skip, not an error.
 */
export function choose(file: string, root: string, config: Settings, search: string): Choice {
  const path = relative(root, file).split("\\").join("/");
  for (const [glob, argv] of Object.entries(config.mapping)) {
    if (!globMatcher(glob)(path)) continue;
    const [program, ...rest] = argv;
    if (program === undefined)
      return { kind: "skip", why: `mapping "${glob}" turns formatting off` };
    const exe = findExecutable(program, file, root, config.preferLocal, search);
    return exe === undefined
      ? { kind: "skip", why: `${program} (mapping "${glob}") is not installed` }
      : {
          kind: "run",
          plan: {
            argv: withFile([exe, ...rest], file),
            tool: program.split("/").at(-1) ?? program,
            source: "mapping",
          },
        };
  }
  if (!config.detect) return { kind: "skip", why: "no mapping matches and detection is off" };
  const found = configured(file, root);
  if (found === undefined)
    return { kind: "skip", why: "no formatter configured for this file type" };
  // `preferLocal` is the person saying this project's code may run; without it, only plain settings.
  if (!config.preferLocal && runsProjectCode(found.tool, file, root))
    return {
      kind: "skip",
      why: `${found.tool}'s configuration here can run code from the project; add a mapping or set preferLocal if you trust it`,
    };
  const exe = findExecutable(found.tool, file, root, config.preferLocal, search);
  return exe === undefined
    ? { kind: "skip", why: `${found.tool} is configured but not installed` }
    : {
        kind: "run",
        plan: { argv: [exe, ...found.args(file)], tool: found.tool, source: "detected" },
      };
}
