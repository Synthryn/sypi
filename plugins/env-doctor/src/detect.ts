import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { TOOL, versionFlag, type Configuration } from "./config.ts";

export type Group =
  | "node"
  | "package-manager"
  | "python"
  | "rust"
  | "go"
  | "java"
  | "docker"
  | "tool";

/** One thing the project asks of the machine. */
export interface Requirement {
  readonly group: Group;
  /** The program: node, pnpm, python, rustc... */
  readonly tool: string;
  /** What the project asks for; "" when any version will do. */
  readonly wanted: string;
  readonly dialect: "npm" | "pep";
  /** The file that asks. */
  readonly source: string;
  /** A finding that needs no probe, e.g. two lockfiles. */
  readonly conflict?: string;
}

const MAX_BYTES = 256 * 1024;

function read(root: string, name: string): string | undefined {
  const path = join(root, name);
  try {
    if (!statSync(path).isFile()) return undefined;
    return readFileSync(path, "utf8")
      .slice(0, MAX_BYTES)
      .replace(/^\uFEFF/u, "");
  } catch {
    return undefined;
  }
}
const firstLine = (text: string) =>
  text
    .split(/\r?\n/u)
    .map((line) => line.replace(/#.*/u, "").trim())
    .find((line) => line !== "");
const json = (text: string | undefined): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const PM_LOCKS: readonly (readonly [string, string])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];
const PM_NAMES = ["npm", "pnpm", "yarn", "bun"];
/** `.tool-versions` / mise names to the group and program they stand for. */
const MANAGED: Readonly<Record<string, readonly [Group, string]>> = {
  nodejs: ["node", "node"],
  node: ["node", "node"],
  python: ["python", "python"],
  golang: ["go", "go"],
  go: ["go", "go"],
  rust: ["rust", "rustc"],
  java: ["java", "java"],
  pnpm: ["package-manager", "pnpm"],
  yarn: ["package-manager", "yarn"],
  bun: ["package-manager", "bun"],
};

/** Java asks for `1.8` as 8. */
const javaMajor = (raw: string) => {
  const found = /\d+(?:\.\d+){0,2}/u.exec(raw)?.[0] ?? "";
  return found.startsWith("1.") ? found.slice(2) : found;
};

export function detect(root: string, config: Configuration): Requirement[] {
  const out: Requirement[] = [];
  const add = (
    group: Group,
    tool: string,
    wanted: string,
    source: string,
    dialect: "npm" | "pep" = "npm",
  ) => {
    if (!out.some((item) => item.tool === tool && item.wanted === wanted && item.source === source))
      out.push({ group, tool, wanted, dialect, source });
  };
  const pkg = json(read(root, "package.json"));
  const engines = record(pkg["engines"]);
  const volta = record(pkg["volta"]);

  // node
  for (const file of [".nvmrc", ".node-version"]) {
    const text = read(root, file);
    const line = text === undefined ? undefined : firstLine(text);
    if (line !== undefined) add("node", "node", line, file);
  }
  if (str(engines["node"]) !== "")
    add("node", "node", str(engines["node"]), "package.json engines");
  if (str(volta["node"]) !== "") add("node", "node", str(volta["node"]), "package.json volta");

  // package manager
  const declared = /^(npm|pnpm|yarn|bun)@([^+\s]+)/u.exec(str(pkg["packageManager"]));
  const locks = PM_LOCKS.filter(([file]) => existsSync(join(root, file)));
  const lockManagers = [...new Set(locks.map(([, name]) => name))];
  if (declared)
    add(
      "package-manager",
      declared[1] as string,
      declared[2] as string,
      "package.json packageManager",
    );
  for (const name of PM_NAMES) {
    if (str(engines[name]) !== "")
      add("package-manager", name, str(engines[name]), "package.json engines");
    if (str(volta[name]) !== "")
      add("package-manager", name, str(volta[name]), "package.json volta");
  }
  const lockNames = locks.map(([file]) => file).join(", ");
  if (config.checkLockfiles && declared && lockManagers.some((name) => name !== declared[1]))
    out.push({
      group: "package-manager",
      tool: "lockfile",
      wanted: declared[1] as string,
      dialect: "npm",
      source: lockNames,
      conflict: `packageManager says ${declared[1]}, but ${lockNames} belongs to another package manager`,
    });
  else if (config.checkLockfiles && !declared && lockManagers.length > 1)
    out.push({
      group: "package-manager",
      tool: "lockfile",
      wanted: "",
      dialect: "npm",
      source: lockNames,
      conflict: `Several package managers' lockfiles are committed: ${lockNames}`,
    });
  else if (!declared && lockManagers.length === 1)
    add("package-manager", lockManagers[0] as string, "", lockNames);

  // python
  const python = read(root, ".python-version");
  const pyLine = python === undefined ? undefined : firstLine(python);
  if (pyLine !== undefined) add("python", "python", pyLine, ".python-version");
  const pyproject = read(root, "pyproject.toml");
  const requires = pyproject && /^\s*requires-python\s*=\s*["']([^"']+)["']/mu.exec(pyproject)?.[1];
  if (requires) add("python", "python", requires, "pyproject.toml requires-python", "pep");
  const poetry = pyproject && /^\s*python\s*=\s*["']([^"']+)["']/mu.exec(pyproject)?.[1];
  if (poetry) add("python", "python", poetry, "pyproject.toml poetry");
  const pipfile = read(root, "Pipfile");
  const pipVersion = pipfile && /^\s*python_version\s*=\s*["']([^"']+)["']/mu.exec(pipfile)?.[1];
  if (pipVersion) add("python", "python", pipVersion, "Pipfile");

  // rust
  for (const file of ["rust-toolchain.toml", "rust-toolchain"]) {
    const text = read(root, file);
    if (text === undefined) continue;
    const channel =
      /^\s*channel\s*=\s*["']([^"']+)["']/mu.exec(text)?.[1] ??
      (text.includes("[") ? undefined : firstLine(text));
    if (channel) add("rust", "rustc", channel, file);
  }
  const cargo = read(root, "Cargo.toml");
  const msrv = cargo && /^\s*rust-version\s*=\s*["']([^"']+)["']/mu.exec(cargo)?.[1];
  if (msrv) add("rust", "rustc", `>=${msrv}`, "Cargo.toml rust-version");

  // go
  const mod = read(root, "go.mod");
  if (mod !== undefined) {
    const goLine = /^go\s+(\d+\.\d+(?:\.\d+)?)/mu.exec(mod)?.[1];
    if (goLine) add("go", "go", `>=${goLine}`, "go.mod go");
    const chain = /^toolchain\s+go(\d+\.\d+(?:\.\d+)?)/mu.exec(mod)?.[1];
    if (chain) add("go", "go", chain, "go.mod toolchain");
  }

  // java
  const javaVersion = read(root, ".java-version");
  const jLine = javaVersion === undefined ? undefined : firstLine(javaVersion);
  if (jLine) add("java", "java", javaMajor(jLine), ".java-version");
  const sdkman = read(root, ".sdkmanrc");
  const sdk = sdkman && /^\s*java\s*=\s*(\S+)/mu.exec(sdkman)?.[1];
  if (sdk) add("java", "java", javaMajor(sdk), ".sdkmanrc");
  const pom = read(root, "pom.xml");
  const release =
    pom &&
    /<(?:maven\.compiler\.(?:release|source|target)|java\.version)>\s*([\d.]+)\s*</u.exec(pom)?.[1];
  if (release) add("java", "java", `>=${javaMajor(release)}`, "pom.xml");
  for (const file of ["build.gradle", "build.gradle.kts"]) {
    const text = read(root, file);
    const level =
      text &&
      (/JavaLanguageVersion\.of\(\s*(\d+)\s*\)/u.exec(text)?.[1] ??
        /JavaVersion\.VERSION_(\d+(?:_\d+)?)/u.exec(text)?.[1]?.replace("_", ".") ??
        /sourceCompatibility\s*=\s*['"]?([\d.]+)/u.exec(text)?.[1]);
    if (level) add("java", "java", `>=${javaMajor(level)}`, file);
  }

  // asdf and mise files name every language at once
  const versions = read(root, ".tool-versions");
  for (const line of versions?.split(/\r?\n/u) ?? []) {
    const [name = "", value = ""] = line.replace(/#.*/u, "").trim().split(/\s+/u);
    const kind = MANAGED[name];
    if (!kind || value === "") continue;
    add(kind[0], kind[1], kind[1] === "java" ? javaMajor(value) || value : value, ".tool-versions");
  }
  for (const file of ["mise.toml", ".mise.toml"]) {
    const text = read(root, file);
    for (const match of text?.matchAll(
      /^\s*([a-z]+)\s*=\s*(?:\{[^}]*version\s*=\s*)?["']([^"']+)["']/gmu,
    ) ?? []) {
      const kind = MANAGED[match[1] as string];
      if (kind)
        add(
          kind[0],
          kind[1],
          kind[1] === "java"
            ? javaMajor(match[2] as string) || (match[2] as string)
            : (match[2] as string),
          file,
        );
    }
  }

  // docker
  const dockerFile = [
    "Dockerfile",
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
    ".devcontainer/devcontainer.json",
    ".devcontainer.json",
  ].find((file) => existsSync(join(root, file)));
  if (dockerFile) add("docker", "docker", "", dockerFile);

  // the project's own required tools
  for (const entry of config.tools) {
    const match = TOOL.exec(entry);
    if (match) add("tool", match[1] as string, match[2] ?? "", "settings");
  }
  return out.filter(
    (item) => !config.skip.includes(item.group) && !config.skip.includes(item.tool),
  );
}

/** The command that makes `tool` print its version, or several to try in order. */
export function probes(tool: string, config: Configuration): string[][] {
  switch (tool) {
    case "python":
      return [
        ["python3", "--version"],
        ["python", "--version"],
      ];
    case "go":
      return [["go", "version"]];
    case "java":
      return [["java", "-version"]];
    default:
      return [[tool, versionFlag(config, tool)]];
  }
}
