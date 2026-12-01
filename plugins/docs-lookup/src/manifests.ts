import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseTables, plain, strings } from "./toml.ts";

export const ECOSYSTEMS = ["npm", "pypi", "cargo", "go"] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];

/** A dependency a workspace manifest declares. */
export interface Dep {
  readonly name: string;
  readonly ecosystem: Ecosystem;
  /** The version requirement as written ("" when none). */
  readonly range: string;
  /** The manifest, relative to the workspace. */
  readonly manifest: string;
  /** The folder of the manifest. */
  readonly dir: string;
  /** runtime, dev, peer, optional, build or an extra's name. */
  readonly scope: string;
}

const SKIP = [
  "node_modules",
  "target",
  "dist",
  "build",
  "vendor",
  "venv",
  "env",
  "__pycache__",
  "site-packages",
];
const read = (path: string): string | undefined => {
  try {
    return statSync(path).size > 2_000_000 ? undefined : readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};
const entries = (path: string) => {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
};

function packageJson(text: string): Omit<Dep, "manifest" | "dir" | "ecosystem">[] {
  let parsed: Record<string, unknown>;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
    parsed = Object.fromEntries(Object.entries(raw));
  } catch {
    return [];
  }
  const out: Omit<Dep, "manifest" | "dir" | "ecosystem">[] = [];
  for (const [field, scope] of [
    ["dependencies", "runtime"],
    ["devDependencies", "dev"],
    ["peerDependencies", "peer"],
    ["optionalDependencies", "optional"],
  ] as const) {
    const table = parsed[field];
    if (table && typeof table === "object")
      for (const [name, range] of Object.entries(table))
        if (typeof range === "string") out.push({ name, range, scope });
  }
  return out;
}

/** A pip requirement line: the name and its specifier. */
function requirement(line: string, scope: string) {
  const found = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;#]*)/u.exec(line);
  return found ? [{ name: found[1] as string, range: (found[2] as string).trim(), scope }] : [];
}

function pyproject(text: string): Omit<Dep, "manifest" | "dir" | "ecosystem">[] {
  const tables = parseTables(text);
  const out: Omit<Dep, "manifest" | "dir" | "ecosystem">[] = [];
  for (const [table, keys] of tables) {
    if (table === "project")
      out.push(
        ...strings(keys.get("dependencies")).flatMap((line) => requirement(line, "runtime")),
      );
    else if (table === "project.optional-dependencies" || table === "dependency-groups")
      for (const [group, value] of keys)
        out.push(...strings(value).flatMap((line) => requirement(line, group)));
    else if (/^tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies$/u.test(table))
      for (const [name, value] of keys) {
        const range = /^["']/u.test(value)
          ? plain(value)
          : (/version\s*=\s*["']([^"']*)/u.exec(value)?.[1] ?? "");
        if (name !== "python" && !name.includes("."))
          out.push({
            name,
            range,
            scope: table.includes("group") || table.includes("dev") ? "dev" : "runtime",
          });
      }
  }
  return out;
}

function cargoToml(text: string): Omit<Dep, "manifest" | "dir" | "ecosystem">[] {
  const out: Omit<Dep, "manifest" | "dir" | "ecosystem">[] = [];
  const scopes: Record<string, string> = {
    dependencies: "runtime",
    "dev-dependencies": "dev",
    "build-dependencies": "build",
    "workspace.dependencies": "runtime",
  };
  for (const [table, keys] of parseTables(text)) {
    const scope = scopes[table];
    if (scope !== undefined) {
      for (const [key, value] of keys) {
        const name = key.split(".")[0] as string;
        if (key.includes(".") && key.split(".")[1] !== "version") continue;
        const range = /^["']/u.test(value)
          ? plain(value)
          : (/version\s*=\s*["']([^"']*)/u.exec(value)?.[1] ?? plain(value));
        if (!out.some((dep) => dep.name === name && dep.scope === scope))
          out.push({ name, range, scope });
      }
      continue;
    }
    const sub =
      /^(dependencies|dev-dependencies|build-dependencies|workspace\.dependencies)\.(.+)$/u.exec(
        table,
      );
    if (sub)
      out.push({
        name: sub[2] as string,
        range: plain(keys.get("version")),
        scope: scopes[sub[1] as string] as string,
      });
  }
  return out;
}

function goMod(text: string): Omit<Dep, "manifest" | "dir" | "ecosystem">[] {
  const out: Omit<Dep, "manifest" | "dir" | "ecosystem">[] = [];
  let block = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(/\/\/.*$/u, "").trim();
    const indirect = raw.includes("// indirect");
    if (/^require\s*\($/u.test(line)) block = true;
    else if (block && line === ")") block = false;
    else {
      const found = (block ? /^(\S+)\s+(v\S+)$/u : /^require\s+(\S+)\s+(v\S+)$/u).exec(line);
      if (found)
        out.push({
          name: found[1] as string,
          range: found[2] as string,
          scope: indirect ? "indirect" : "runtime",
        });
    }
  }
  return out;
}

/** The dependencies the manifests under `workspace` declare, nearest manifests first, each (ecosystem, name) once. */
export function scanDependencies(workspace: string, depth: number): Dep[] {
  const out: Dep[] = [];
  const seen = new Set<string>();
  const add = (
    dir: string,
    file: string,
    ecosystem: Ecosystem,
    found: Omit<Dep, "manifest" | "dir" | "ecosystem">[],
  ) => {
    for (const dep of found) {
      const key = `${ecosystem}:${dep.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...dep, ecosystem, manifest: relative(workspace, join(dir, file)) || file, dir });
    }
  };
  const visit = (dir: string, level: number) => {
    const listing = entries(dir);
    const names = new Set(listing.filter((entry) => entry.isFile()).map((entry) => entry.name));
    const text = (file: string) => (names.has(file) ? read(join(dir, file)) : undefined);
    const pkg = text("package.json");
    if (pkg !== undefined) add(dir, "package.json", "npm", packageJson(pkg));
    const py = text("pyproject.toml");
    if (py !== undefined) add(dir, "pyproject.toml", "pypi", pyproject(py));
    for (const file of [...names]
      .filter((name) => /^requirements[\w.-]*\.txt$/u.test(name))
      .toSorted()) {
      const lines = (read(join(dir, file)) ?? "")
        .split(/\r?\n/u)
        .filter((line) => !/^\s*(?:[#-]|$)/u.test(line));
      add(
        dir,
        file,
        "pypi",
        lines.flatMap((line) => requirement(line, "runtime")),
      );
    }
    const cargo = text("Cargo.toml");
    if (cargo !== undefined) add(dir, "Cargo.toml", "cargo", cargoToml(cargo));
    const mod = text("go.mod");
    if (mod !== undefined) add(dir, "go.mod", "go", goMod(mod));
    if (level >= depth) return;
    for (const entry of listing.toSorted((a, b) => a.name.localeCompare(b.name)))
      if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP.includes(entry.name))
        visit(join(dir, entry.name), level + 1);
  };
  visit(workspace, 0);
  return out;
}

/** The ecosystems whose manifest sits in the workspace folder, even when it declares nothing. */
export function manifestEcosystems(workspace: string): Ecosystem[] {
  const names = new Set(
    entries(workspace)
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name),
  );
  return [
    ...(names.has("package.json") ? (["npm"] as const) : []),
    ...(names.has("pyproject.toml") ||
    [...names].some((name) => /^requirements[\w.-]*\.txt$/u.test(name))
      ? (["pypi"] as const)
      : []),
    ...(names.has("Cargo.toml") ? (["cargo"] as const) : []),
    ...(names.has("go.mod") ? (["go"] as const) : []),
  ];
}
