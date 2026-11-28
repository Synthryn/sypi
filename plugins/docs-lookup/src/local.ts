import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { Ecosystem } from "./manifests.ts";
import type { Doc } from "./sections.ts";

/** Where the machine keeps caches and environments: injected so tests need no real home. */
export interface Env {
  readonly home: string;
  readonly vars: Readonly<Record<string, string | undefined>>;
}
export interface Installed {
  readonly version: string;
  /** The folder the documentation files are in; undefined when only the version is known. */
  readonly dir: string | undefined;
}
interface Subject {
  readonly name: string;
  readonly ecosystem: Ecosystem;
  /** The manifest's folder. */
  readonly dir: string;
  readonly range: string;
}

const entries = (path: string): string[] => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};
const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const text = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};
/** A JSON file as an object; empty when it is missing or not an object. */
function json(path: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
/** The first `limit` bytes of a file, or undefined when it is not a readable file. */
function head(path: string, limit: number): { text: string; truncated: boolean } | undefined {
  let fd: number | undefined;
  try {
    if (!statSync(path).isFile()) return undefined;
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(limit + 1);
    const got = readSync(fd, buffer, 0, limit + 1, 0);
    return {
      text: buffer.subarray(0, Math.min(got, limit)).toString("utf8"),
      truncated: got > limit,
    };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** `dir` and its parents up to and including `workspace`. */
function chain(dir: string, workspace: string): string[] {
  const out: string[] = [];
  for (let at = dir; ; at = dirname(at)) {
    out.push(at);
    if (at === workspace || dirname(at) === at || relative(workspace, at).startsWith("..")) break;
  }
  return out;
}

const normalized = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, "-");

function npmInstalled(subject: Subject, workspace: string): Installed | undefined {
  for (const dir of chain(subject.dir, workspace)) {
    const base = join(dir, "node_modules", ...subject.name.split("/"));
    const version = json(join(base, "package.json"))["version"];
    if (typeof version === "string") return { version, dir: base };
  }
  return undefined;
}

function pythonInstalled(subject: Subject, workspace: string, env: Env): Installed | undefined {
  const venvs = [
    ...chain(subject.dir, workspace).flatMap((dir) =>
      [".venv", "venv", "env"].map((name) => join(dir, name)),
    ),
    ...(env.vars["VIRTUAL_ENV"] ? [env.vars["VIRTUAL_ENV"]] : []),
  ];
  const wanted = normalized(subject.name);
  for (const venv of venvs) {
    const sites = [
      join(venv, "Lib", "site-packages"),
      ...entries(join(venv, "lib"))
        .filter((name) => name.startsWith("python"))
        .map((name) => join(venv, "lib", name, "site-packages")),
    ];
    for (const site of sites)
      for (const entry of entries(site)) {
        const found = /^(.+?)-(\d[^-]*)\.dist-info$/u.exec(entry);
        if (found && normalized(found[1] as string) === wanted)
          return { version: found[2] as string, dir: join(site, entry) };
      }
  }
  return undefined;
}

const cargoHome = (env: Env) => env.vars["CARGO_HOME"] ?? join(env.home, ".cargo");
function cargoInstalled(subject: Subject, workspace: string, env: Env): Installed | undefined {
  let version: string | undefined;
  for (const dir of chain(subject.dir, workspace)) {
    const lock = text(join(dir, "Cargo.lock"));
    if (lock === undefined) continue;
    const escaped = subject.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    version = new RegExp(
      `\\[\\[package\\]\\]\\s*\\nname = "${escaped}"\\s*\\nversion = "([^"]+)"`,
      "u",
    ).exec(lock)?.[1];
    break;
  }
  const registry = join(cargoHome(env), "registry", "src");
  const roots = [
    ...chain(subject.dir, workspace).map((dir) => join(dir, "vendor")),
    ...entries(registry).map((index) => join(registry, index)),
  ];
  for (const root of roots) {
    const names = entries(root);
    const exact = version === undefined ? undefined : `${subject.name}-${version}`;
    const found =
      exact !== undefined && names.includes(exact)
        ? exact
        : version === undefined
          ? names
              .filter((name) =>
                new RegExp(
                  `^${subject.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}-\\d`,
                  "u",
                ).test(name),
              )
              .toSorted()
              .at(-1)
          : undefined;
    if (found !== undefined)
      return { version: found.slice(subject.name.length + 1), dir: join(root, found) };
  }
  if (version === undefined) return undefined;
  const vendored = chain(subject.dir, workspace)
    .map((dir) => join(dir, "vendor", subject.name))
    .find(isDir);
  return { version, dir: vendored };
}

/** Go escapes capital letters in module cache paths: `!` and the lower-case letter. */
const escapeModule = (module: string) =>
  module.replace(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`);
function goInstalled(subject: Subject, workspace: string, env: Env): Installed | undefined {
  if (subject.range === "") return undefined;
  const vendored = chain(subject.dir, workspace)
    .map((dir) => join(dir, "vendor", subject.name))
    .find(isDir);
  const cache =
    env.vars["GOMODCACHE"] ??
    join((env.vars["GOPATH"] ?? join(env.home, "go")).split(":")[0] as string, "pkg", "mod");
  const cached = join(cache, `${escapeModule(subject.name)}@${subject.range}`);
  return { version: subject.range, dir: isDir(cached) ? cached : vendored };
}

/** The installed copy of a dependency: its exact version and where its files are. */
export function installedOf(subject: Subject, workspace: string, env: Env): Installed | undefined {
  switch (subject.ecosystem) {
    case "npm":
      return npmInstalled(subject, workspace);
    case "pypi":
      return pythonInstalled(subject, workspace, env);
    case "cargo":
      return cargoInstalled(subject, workspace, env);
    case "go":
      return goInstalled(subject, workspace, env);
  }
}

export interface LocalOptions {
  readonly bytes: number;
  readonly includeTypes: boolean;
}
const README = /^readme(?:\.(?:md|markdown|txt|rst))?$/iu;

/** Paths read as the person sees them: relative to the workspace, or with the home folder as ~. */
const shown = (path: string, workspace: string, env: Env) => {
  const inside = relative(workspace, path);
  if (!inside.startsWith("..")) return inside.split(sep).join("/");
  return path.startsWith(env.home) ? `~${path.slice(env.home.length)}` : path;
};

function readDoc(
  path: string,
  id: string,
  label: string,
  language: string,
  o: LocalOptions,
  workspace: string,
  env: Env,
): Doc[] {
  const got = head(path, o.bytes);
  return got === undefined || got.text.trim() === ""
    ? []
    : [
        {
          id,
          label,
          language,
          text: got.text,
          origin: shown(path, workspace, env),
          truncated: got.truncated,
        },
      ];
}

/** The first `.d.ts` path found in a package.json `types` value (a string, or a conditions object). */
function named(value: unknown): string | undefined {
  if (typeof value === "string") return /\.d\.[cm]?ts$/u.test(value) ? value : undefined;
  if (value && typeof value === "object")
    for (const inner of Object.values(value)) {
      const found = named(inner);
      if (found) return found;
    }
  return undefined;
}

/** The type declaration file an npm package names, else a `.d.ts` beside its entry, else its DefinitelyTyped package. */
function npmTypes(
  dir: string,
  name: string,
  workspace: string,
  subject: string,
): string | undefined {
  const pkg = json(join(dir, "package.json"));
  const exports = pkg["exports"] as Record<string, unknown> | string | undefined;
  const root = exports && typeof exports === "object" ? (exports["."] ?? exports) : undefined;
  const main =
    typeof pkg["main"] === "string" ? pkg["main"].replace(/\.[cm]?js$/u, ".d.ts") : undefined;
  const candidates = [
    named(pkg["types"]),
    named(pkg["typings"]),
    named(root),
    main,
    "index.d.ts",
  ].filter((c): c is string => typeof c === "string");
  for (const candidate of candidates) {
    const path = join(dir, candidate);
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
  const flat = name.startsWith("@") ? name.slice(1).replace("/", "__") : name;
  for (const parent of chain(subject, workspace)) {
    const path = join(parent, "node_modules", "@types", flat, "index.d.ts");
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
  return undefined;
}

/** The documentation files of an installed dependency. */
export function localDocs(
  subject: Subject,
  found: Installed,
  workspace: string,
  env: Env,
  o: LocalOptions,
): Doc[] {
  const dir = found.dir;
  if (dir === undefined) return [];
  const read = (path: string, id: string, label: string, language: string) =>
    readDoc(path, id, label, language, o, workspace, env);
  const readme = (folder: string) => {
    const file = entries(folder)
      .filter((name) => README.test(name))
      .toSorted()[0];
    return file === undefined ? [] : read(join(folder, file), "readme", "README", "markdown");
  };
  switch (subject.ecosystem) {
    case "npm": {
      const types = o.includeTypes
        ? npmTypes(dir, subject.name, workspace, subject.dir)
        : undefined;
      return [
        ...readme(dir),
        ...(types === undefined ? [] : read(types, "types", "Type declarations", "ts")),
      ];
    }
    case "pypi": {
      const metadata = text(join(dir, "METADATA")) ?? "";
      const body = metadata.slice(metadata.search(/\r?\n\r?\n/u)).trim();
      const docs: Doc[] =
        body === ""
          ? []
          : [
              {
                id: "readme",
                label: "Description",
                language: "markdown",
                text: body.slice(0, o.bytes),
                origin: shown(join(dir, "METADATA"), workspace, env),
                truncated: body.length > o.bytes,
              },
            ];
      if (!o.includeTypes) return docs;
      const site = dirname(dir);
      const top =
        (text(join(dir, "top_level.txt")) ?? "").split(/\r?\n/u)[0]?.trim() ||
        subject.name.replace(/[-.]+/gu, "_");
      const source = [join(site, top, "__init__.py"), join(site, `${top}.py`)].find((path) =>
        statSync(path, { throwIfNoEntry: false })?.isFile(),
      );
      return [
        ...docs,
        ...(source === undefined ? [] : read(source, "docstrings", "Docstrings", "python")),
      ];
    }
    case "cargo":
      return [
        ...readme(dir),
        ...(o.includeTypes ? read(join(dir, "src", "lib.rs"), "source", "Crate docs", "rust") : []),
      ];
    case "go": {
      const files = entries(dir)
        .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))
        .toSorted((a, b) => (a === "doc.go" ? -1 : b === "doc.go" ? 1 : a.localeCompare(b)))
        .slice(0, 6);
      const sources = o.includeTypes
        ? files.flatMap((file) =>
            read(join(dir, file), `source-${file.replace(/\.go$/u, "")}`, file, "go"),
          )
        : [];
      return [...readme(dir), ...sources];
    }
  }
}
