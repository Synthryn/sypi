import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Configuration, Manager, Source } from "./config.ts";
import { firstString, parseTables, plain, strings } from "./toml.ts";

export interface Task {
  /** `source:name`: unique across sources. */
  readonly id: string;
  readonly name: string;
  readonly source: Source;
  /** The program and its fixed arguments; the caller's arguments follow `separator`. */
  readonly base: readonly string[];
  readonly separator: readonly string[];
  /** What the task is, in the project's own words (a comment, a description, the script body). */
  readonly description: string;
}

/** The command line the task runs with these arguments. */
export const argvOf = (item: Task, args: readonly string[]): string[] => [
  ...item.base,
  ...(args.length > 0 ? [...item.separator, ...args] : []),
];

const MAX_PER_SOURCE = 200;
const read = (file: string): string | undefined => {
  try {
    return statSync(file).size <= 2_000_000 ? readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
};
const first = (root: string, names: readonly string[]) =>
  names.map((name) => read(join(root, name))).find((text) => text !== undefined);
const oneLineHead = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, 160);

function task(
  source: Source,
  name: string,
  base: readonly string[],
  description = "",
  separator: readonly string[] = [],
): Task {
  return {
    id: `${source}:${name}`,
    name,
    source,
    base,
    separator,
    description: oneLineHead(description),
  };
}

function packageManager(root: string, text: string, setting: Manager): Exclude<Manager, "auto"> {
  if (setting !== "auto") return setting;
  const field = /"packageManager"\s*:\s*"(npm|pnpm|yarn|bun)@/u.exec(text)?.[1];
  if (field) return field as Exclude<Manager, "auto">;
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb"))) return "bun";
  return "npm";
}

function packageJson(root: string, config: Configuration): Task[] {
  const text = read(join(root, "package.json"));
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const scripts =
    parsed && typeof parsed === "object" && "scripts" in parsed ? parsed.scripts : null;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return [];
  const manager = packageManager(root, text, config.packageManager);
  return Object.entries(scripts)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, body]) =>
      task("package.json", name, [manager, "run", name], body, manager === "npm" ? ["--"] : []),
    );
}

function makefile(root: string): Task[] {
  const text = first(root, ["GNUmakefile", "makefile", "Makefile"]);
  if (text === undefined) return [];
  const found = new Map<string, Task>();
  let comment = "";
  for (const line of text.split(/\r?\n/u)) {
    const note = /^##\s?(.*)$/u.exec(line);
    if (note) {
      comment = note[1] as string;
      continue;
    }
    const rule = /^([^\s:=#$%][^:=#]*?)\s*:(?![=:])(.*)$/u.exec(line);
    if (rule) {
      const trailing = /##\s?(.*)$/u.exec(rule[2] as string)?.[1] ?? "";
      for (const name of (rule[1] as string).split(/\s+/u))
        if (/^[A-Za-z0-9_][A-Za-z0-9_-]*$/u.test(name) && !found.has(name))
          found.set(name, task("make", name, ["make", name], trailing || comment));
    }
    comment = "";
  }
  return [...found.values()];
}

const JUST_KEYWORDS = new Set(["set", "alias", "export", "import", "mod", "unexport"]);
function justfile(root: string): Task[] {
  const text = first(root, ["justfile", "Justfile", ".justfile"]);
  if (text === undefined) return [];
  const found: Task[] = [];
  let comment = "";
  let hidden = false;
  for (const line of text.split(/\r?\n/u)) {
    const note = /^#\s?(.*)$/u.exec(line);
    if (note) {
      comment = note[1] as string;
      continue;
    }
    hidden ||= /^\[\s*private\s*\]/u.test(line);
    const recipe = /^@?([A-Za-z_][A-Za-z0-9_-]*)((?:\s+[^:=\s][^:]*?)?)\s*:(?![=])/u.exec(line);
    if (recipe && !JUST_KEYWORDS.has(recipe[1] as string)) {
      const name = recipe[1] as string;
      const parameters = oneLineHead(recipe[2] as string);
      if (!name.startsWith("_") && !hidden)
        found.push(task("just", name, ["just", name], comment || parameters));
    }
    if (!line.startsWith("[")) {
      comment = "";
      hidden = false;
    }
  }
  return found;
}

function taskfile(root: string): Task[] {
  const text = first(root, ["Taskfile.yml", "Taskfile.yaml", "taskfile.yml", "taskfile.yaml"]);
  if (text === undefined) return [];
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => /^tasks:\s*(#.*)?$/u.test(line));
  if (start < 0) return [];
  const found: Task[] = [];
  let indent = -1;
  let current: { name: string; desc: string; internal: boolean } | undefined;
  const close = () => {
    if (current && !current.internal)
      found.push(task("task", current.name, ["task", current.name], current.desc, ["--"]));
    current = undefined;
  };
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const depth = line.length - line.trimStart().length;
    if (depth === 0) break;
    if (indent < 0) indent = depth;
    const entry = /^\s*["']?([A-Za-z0-9_:.*-]+)["']?:\s*(.*)$/u.exec(line);
    if (depth === indent && entry) {
      close();
      current = { name: entry[1] as string, desc: "", internal: false };
    } else if (current) {
      const desc = /^\s*desc:\s*["']?(.*?)["']?\s*$/u.exec(line)?.[1];
      if (desc !== undefined && depth > indent && current.desc === "") current.desc = desc;
      if (/^\s*internal:\s*true\b/u.test(line)) current.internal = true;
    }
  }
  close();
  return found;
}

function cargo(root: string): Task[] {
  const text = first(root, [".cargo/config.toml", ".cargo/config"]);
  const aliases = text === undefined ? undefined : parseTables(text).get("alias");
  if (!aliases) return [];
  return [...aliases].map(([name, value]) =>
    task("cargo", name, ["cargo", name], `cargo ${strings(value).join(" ") || plain(value)}`),
  );
}

/** Task runners declared in pyproject.toml: each table of scripts and the program that runs it. */
const PYTHON_RUNNERS: readonly (readonly [string, readonly string[]])[] = [
  ["tool.poe.tasks", ["poe"]],
  ["tool.pdm.scripts", ["pdm", "run"]],
  ["tool.rye.scripts", ["rye", "run"]],
];
function python(root: string): Task[] {
  const text = read(join(root, "pyproject.toml"));
  if (text === undefined) return [];
  const tables = parseTables(text);
  const found = new Map<string, Task>();
  for (const [table, program] of PYTHON_RUNNERS) {
    const add = (name: string, body: string) => {
      if (!name.startsWith("_") && !found.has(name))
        found.set(name, task("python", name, [...program, name], body));
    };
    for (const [name, value] of tables.get(table) ?? []) add(name, helpOf(value));
    for (const [header, keys] of tables)
      if (header.startsWith(`${table}.`))
        add(
          header.slice(table.length + 1),
          plain(keys.get("help")) || plain(keys.get("cmd")) || plain(keys.get("shell")),
        );
  }
  return [...found.values()];
}
const helpOf = (value: string) =>
  /help\s*=\s*(["'])(.*?)\1/u.exec(value)?.[2] ?? firstString(value);

const MISE_FILES = ["mise.toml", ".mise.toml", ".config/mise.toml", ".config/mise/config.toml"];
const MISE_DIRECTORIES = ["mise-tasks", ".mise/tasks", ".config/mise/tasks"];
function miseFiles(top: string, directory: string, found: Map<string, Task>, depth = 0) {
  let entries: string[];
  try {
    entries = readdirSync(directory).toSorted((a, b) => a.localeCompare(b));
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry);
    let stats;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isDirectory() && depth < 3) miseFiles(top, path, found, depth + 1);
    else if (stats.isFile() && !entry.startsWith(".")) {
      const name = relative(top, path).split(sep).join(":");
      const about = /^\s*#(?:MISE|USAGE)\s+(?:description|about)=["']?(.*?)["']?\s*$/mu.exec(
        read(path)?.slice(0, 4000) ?? "",
      )?.[1];
      if (!found.has(name)) found.set(name, task("mise", name, ["mise", "run", name], about ?? ""));
    }
  }
}
function mise(root: string): Task[] {
  const found = new Map<string, Task>();
  for (const file of MISE_FILES) {
    const text = read(join(root, file));
    if (text === undefined) continue;
    const tables = parseTables(text);
    for (const [name, value] of tables.get("tasks") ?? [])
      if (!found.has(name))
        found.set(name, task("mise", name, ["mise", "run", name], helpOf(value)));
    for (const [header, keys] of tables)
      if (header.startsWith("tasks.") && !found.has(header.slice(6)))
        found.set(
          header.slice(6),
          task(
            "mise",
            header.slice(6),
            ["mise", "run", header.slice(6)],
            plain(keys.get("description")) || plain(keys.get("run")),
          ),
        );
  }
  for (const directory of MISE_DIRECTORIES)
    miseFiles(join(root, directory), join(root, directory), found);
  return [...found.values()];
}

/** The project's tasks from every enabled source, each source's own order kept. */
export function discover(root: string, config: Configuration): Task[] {
  const sources: Readonly<Record<Source, () => Task[]>> = {
    "package.json": () => packageJson(root, config),
    make: () => makefile(root),
    just: () => justfile(root),
    task: () => taskfile(root),
    cargo: () => cargo(root),
    python: () => python(root),
    mise: () => mise(root),
  };
  return config.sources.flatMap((source) =>
    sources[source]()
      .filter((item) => item.name.length <= 120)
      .slice(0, MAX_PER_SOURCE),
  );
}

/** The task a name or id refers to; a bare name shared by several sources is `undefined` with the ids. */
export function resolve(
  tasks: readonly Task[],
  name: string,
): { task: Task } | { candidates: readonly string[] } {
  const exact = tasks.find((candidate) => candidate.id === name);
  if (exact) return { task: exact };
  const named = tasks.filter((candidate) => candidate.name === name);
  const only = named[0];
  return named.length === 1 && only ? { task: only } : { candidates: named.map(({ id }) => id) };
}
