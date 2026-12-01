import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import type { Framework } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = [
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/opt/homebrew/bin",
  "/usr/local/go/bin",
  join(homedir(), ".cargo/bin"),
].join(delimiter);

const text = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const has = (root: string, names: readonly string[]) =>
  names.some((name) => existsSync(join(root, name)));
const withExtensions = (stem: string) =>
  ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `${stem}.${ext}`);

interface Package {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  jest?: unknown;
}

/** The string-valued entries of a JSON object; anything else is dropped. */
const strings = (value: unknown): Record<string, string> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value).filter(([, entry]) => typeof entry === "string"))
    : {};
/** The frameworks the project's own files name, in a fixed order (the first is the default). */
export function detect(root: string): Framework[] {
  let pkg: Package = {};
  try {
    const raw: unknown = JSON.parse(text(join(root, "package.json")) || "{}");
    if (typeof raw === "object" && raw !== null)
      pkg = {
        dependencies: strings(Reflect.get(raw, "dependencies")),
        devDependencies: strings(Reflect.get(raw, "devDependencies")),
        peerDependencies: strings(Reflect.get(raw, "peerDependencies")),
        scripts: strings(Reflect.get(raw, "scripts")),
        jest: Reflect.get(raw, "jest"),
      };
  } catch {
    // A broken package.json names nothing.
  }
  const deps = { ...pkg.peerDependencies, ...pkg.dependencies, ...pkg.devDependencies };
  const scripts = Object.values(pkg.scripts ?? {}).join("\n");
  const found: Framework[] = [];
  if ("vitest" in deps || has(root, withExtensions("vitest.config"))) found.push("vitest");
  if ("jest" in deps || pkg.jest !== undefined || has(root, withExtensions("jest.config")))
    found.push("jest");
  if (/\bnode\b[^\n&|;]*\s--test\b/u.test(scripts)) found.push("node");
  const project = text(join(root, "pyproject.toml"));
  if (
    has(root, ["pytest.ini", "conftest.py"]) ||
    /^\[tool\.pytest/mu.test(project) ||
    /^\[(?:pytest|tool:pytest)\]/mu.test(
      text(join(root, "tox.ini")) + text(join(root, "setup.cfg")),
    ) ||
    (project !== "" && /\bpytest\b/u.test(project))
  )
    found.push("pytest");
  if (has(root, ["Cargo.toml"])) found.push("cargo");
  if (has(root, ["go.mod"])) found.push("go");
  // No manifest names node:test, but a node project whose tests import it uses it.
  if (found.length === 0 && has(root, ["package.json"]) && nodeTestsExist(root)) found.push("node");
  return found;
}

/** Whether a conventional test file at the top of the project or in `test/` imports node:test. */
function nodeTestsExist(root: string): boolean {
  for (const folder of ["", "test", "tests", "src"]) {
    const dir = join(root, folder);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.slice(0, 200)) {
      if (!/\.(?:test|spec)\.[cm]?[jt]s$/u.test(name) && !/^test\.[cm]?[jt]s$/u.test(name))
        continue;
      if (/node:test/u.test(text(join(dir, name)))) return true;
    }
  }
  return false;
}

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Where to find an executable: the project's own `node_modules/.bin` first when preferred, then PATH. */
export function findExecutable(
  name: string,
  root: string,
  preferLocal: boolean,
  search: string,
): string | undefined {
  if (isAbsolute(name) || name.includes("/")) {
    const path = resolve(root, name);
    return runnable(path) ? path : undefined;
  }
  const local = preferLocal ? [join(root, "node_modules/.bin")] : [];
  for (const directory of [...local, ...search.split(delimiter).filter(Boolean)]) {
    const candidate = join(directory, name);
    if (runnable(candidate)) return candidate;
  }
  return undefined;
}
