import type { Ecosystem, Jump } from "./config.ts";
import { jumpOf } from "./semver.ts";

export interface Advisory {
  readonly severity: string;
  readonly title: string;
  readonly url: string;
}

export interface Outdated {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly current: string;
  /** The newest version the manifest's range allows ("" when the tool does not say). */
  readonly wanted: string;
  readonly latest: string;
  /** `dev`, `build`, `indirect` or "". */
  readonly kind: string;
  /** The step from current to latest. */
  readonly jump: Jump;
  /** A page the tool itself named for the package. */
  readonly link: string;
  readonly advisories: readonly Advisory[];
}

/** What a parser reads from one tool's output; anything not a version is dropped by `entry`. */
export interface Raw {
  readonly name: string;
  readonly current?: unknown;
  readonly wanted?: unknown;
  readonly latest?: unknown;
  readonly kind?: unknown;
  readonly link?: unknown;
}

export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** An outdated entry, or undefined when the package is not installed or is not behind. */
export function entry(ecosystem: Ecosystem, raw: Raw): Outdated | undefined {
  const current = text(raw.current);
  const latest = text(raw.latest);
  const wanted = text(raw.wanted);
  const jump = jumpOf(current, latest) || jumpOf(current, wanted);
  if (raw.name === "" || jump === "") return undefined;
  const kind = text(raw.kind).toLowerCase();
  return {
    ecosystem,
    name: raw.name,
    current,
    wanted,
    latest: latest === "" ? wanted : latest,
    kind: kind.startsWith("dev")
      ? "dev"
      : kind.startsWith("build")
        ? "build"
        : kind === "indirect"
          ? kind
          : "",
    jump,
    link: text(raw.link),
    advisories: [],
  };
}

/** The JSON value of a command's output, or undefined when it is not JSON (an error message). */
export function json(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

/** The top-level JSON objects of a stream with no separators (`go list -json`), in order. */
export function objects(output: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let depth = 0;
  let start = 0;
  let quoted = false;
  let escaped = false;
  for (let at = 0; at < output.length; at++) {
    const char = output[at];
    if (quoted) {
      escaped = char === "\\" && !escaped;
      if (char === '"' && !escaped) quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") {
      if (depth++ === 0) start = at;
    } else if (char === "}" && --depth === 0) {
      const parsed = json(output.slice(start, at + 1));
      if (parsed) out.push(record(parsed));
    }
  }
  return out;
}

const lines = (output: string): unknown[] =>
  output
    .split("\n")
    .map((line) => json(line.trim()))
    .filter((value) => value !== undefined);

/** `npm outdated --json` and `pnpm outdated --format json`: `{ name: { current, wanted, latest } }`. */
export function parseNode(output: string): Outdated[] | undefined {
  const parsed = json(output);
  // `npm --json` reports a failure as `{ "error": { code, summary } }` on stdout.
  if (parsed === undefined || "error" in record(parsed)) return undefined;
  return Object.entries(record(parsed)).flatMap(([name, value]) => {
    // Workspaces list a package once per location.
    const info = record(Array.isArray(value) ? value[0] : value);
    const found = entry("node", { name, ...info, kind: info["dependencyType"] ?? info["type"] });
    return found ? [found] : [];
  });
}

/** `yarn outdated --json` (classic): a table line `[name, current, wanted, latest, type, url]`. */
export function parseYarn(output: string): Outdated[] | undefined {
  const table = lines(output)
    .map(record)
    .find((line) => line["type"] === "table");
  if (!table) return output.trim() === "" || lines(output).length > 0 ? [] : undefined;
  const body = record(table["data"])["body"];
  if (!Array.isArray(body)) return [];
  return body.flatMap((row: unknown) => {
    const [name, current, wanted, latest, kind, link] = Array.isArray(row) ? row : [];
    const found = entry("node", { name: text(name), current, wanted, latest, kind, link });
    return found ? [found] : [];
  });
}

/** `pip list --outdated --format json`: `[{ name, version, latest_version }]`. */
export function parsePython(output: string): Outdated[] | undefined {
  const parsed = json(output);
  if (!Array.isArray(parsed)) return undefined;
  return parsed.flatMap((value: unknown) => {
    const info = record(value);
    const latest = info["latest_version"];
    const found = entry("python", {
      name: text(info["name"]),
      current: info["version"],
      wanted: latest,
      latest,
    });
    return found ? [found] : [];
  });
}

/** `go list -u -m -json all`: module objects; the ones with an `Update` are behind. */
export function parseGo(output: string, directOnly: boolean): Outdated[] | undefined {
  const modules = objects(output);
  if (modules.length === 0 && output.trim() !== "") return undefined;
  return modules.flatMap((module) => {
    if (module["Main"] === true || (directOnly && module["Indirect"] === true)) return [];
    const latest = record(module["Update"])["Version"];
    const found = entry("go", {
      name: text(module["Path"]),
      current: module["Version"],
      wanted: latest,
      latest,
      kind: module["Indirect"] === true ? "indirect" : "",
    });
    return found ? [found] : [];
  });
}

/** `cargo outdated --format json`: `{ dependencies: [{ name, project, compat, latest, kind }] }`. */
export function parseCargo(output: string): Outdated[] | undefined {
  const parsed = json(output);
  if (parsed === undefined) return undefined;
  const dependencies = record(parsed)["dependencies"];
  if (!Array.isArray(dependencies)) return [];
  return dependencies.flatMap((value: unknown) => {
    const info = record(value);
    const found = entry("cargo", {
      name: text(info["name"]),
      current: info["project"],
      wanted: info["compat"],
      latest: info["latest"],
      kind: info["kind"],
    });
    return found ? [found] : [];
  });
}
