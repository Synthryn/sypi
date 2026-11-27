import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SEVERITIES, type Severity } from "./config.ts";
import type { Finding } from "./scan.ts";

export interface Pin {
  readonly ecosystem: "npm" | "pypi";
  readonly name: string;
  readonly version: string;
  readonly path: string;
  readonly line: number;
}
export interface Advisory {
  readonly id: string;
  readonly ecosystem: "npm" | "pypi";
  readonly package: string;
  /** First version that is vulnerable; every version before it is fine. Default: all earlier versions. */
  readonly introduced: string | undefined;
  /** First version that is fixed. */
  readonly fixed: string;
  readonly severity: Severity;
  readonly summary: string;
}

const parts = (v: string) =>
  v
    .replace(/^[v=]/u, "")
    .split(/[-+]/u)[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [];

/** shortcut: numeric dotted versions only; prerelease and build tags are ignored. Upgrade if advisories need full semver. */
export function compare(a: string, b: string): number {
  const [left, right] = [parts(a), parts(b)];
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

const EXACT = /^=?v?\d+(?:\.\d+)*(?:-[\w.]+)?$/u;
const lineOf = (text: string, needle: string): number => {
  const at = text.indexOf(needle);
  return at < 0 ? 1 : text.slice(0, at).split("\n").length;
};

/** Pinned versions in one manifest: exact ones in package.json, the lockfile's packages, `name==version` lines. */
export function pinsOf(path: string, text: string): Pin[] {
  const name = basename(path);
  const pins: Pin[] = [];
  if (name === "package.json") {
    const json = JSON.parse(text) as Record<string, unknown>;
    for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const table = json[group];
      if (typeof table !== "object" || table === null) continue;
      for (const [pkg, range] of Object.entries(table))
        if (typeof range === "string" && EXACT.test(range))
          pins.push({
            ecosystem: "npm",
            name: pkg,
            version: range.replace(/^=?v?/u, ""),
            path,
            line: lineOf(text, `"${pkg}"`),
          });
    }
  } else if (name === "package-lock.json") {
    const json = JSON.parse(text) as { packages?: Record<string, { version?: unknown }> };
    for (const [key, entry] of Object.entries(json.packages ?? {})) {
      const pkg = key.split("node_modules/").at(-1);
      if (pkg && typeof entry.version === "string")
        pins.push({
          ecosystem: "npm",
          name: pkg,
          version: entry.version,
          path,
          line: lineOf(text, `"${key}"`),
        });
    }
  } else {
    for (const [index, raw] of text.split("\n").entries()) {
      const match = /^\s*([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*==\s*([0-9][\w.]*)/u.exec(raw);
      if (match)
        pins.push({
          ecosystem: "pypi",
          name: (match[1] as string).toLowerCase().replace(/[-_.]+/gu, "-"),
          version: match[2] as string,
          path,
          line: index + 1,
        });
    }
  }
  return pins;
}

const normal = (ecosystem: string, name: string) =>
  ecosystem === "pypi" ? name.toLowerCase().replace(/[-_.]+/gu, "-") : name;

/** Reads an offline advisory file: `{ "advisories": [...] }` or a bare list. Throws a readable error when it cannot. */
export function loadAdvisories(file: string): Advisory[] {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read the advisory file ${file}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const list = Array.isArray(json) ? json : (json as { advisories?: unknown })?.advisories;
  if (!Array.isArray(list)) throw new Error(`${file} has no advisories list`);
  return list.map((item, at) => {
    const entry = item as Record<string, unknown>;
    const text = (key: string) => (typeof entry[key] === "string" ? (entry[key] as string) : "");
    const ecosystem = text("ecosystem").toLowerCase();
    if ((ecosystem !== "npm" && ecosystem !== "pypi") || !text("package") || !text("fixed"))
      throw new Error(
        `${file}: advisory ${at + 1} needs ecosystem (npm or pypi), package and fixed`,
      );
    const severity = (SEVERITIES as readonly string[]).includes(text("severity"))
      ? (text("severity") as Severity)
      : "high";
    return {
      id: text("id") || `advisory-${at + 1}`,
      ecosystem,
      package: normal(ecosystem, text("package")),
      introduced: text("introduced") || undefined,
      fixed: text("fixed"),
      severity,
      summary: text("summary"),
    };
  });
}

export function auditPins(pins: readonly Pin[], advisories: readonly Advisory[]): Finding[] {
  const out: Finding[] = [];
  for (const pin of pins)
    for (const advisory of advisories) {
      if (
        advisory.ecosystem !== pin.ecosystem ||
        advisory.package !== normal(pin.ecosystem, pin.name)
      )
        continue;
      if (compare(pin.version, advisory.fixed) >= 0) continue;
      if (advisory.introduced !== undefined && compare(pin.version, advisory.introduced) < 0)
        continue;
      out.push({
        severity: advisory.severity,
        category: "dependencies",
        rule: advisory.id,
        title: advisory.summary || `Known vulnerability in ${pin.name}`,
        path: pin.path,
        line: pin.line,
        snippet: `${pin.name}@${pin.version}`,
        fix: `Upgrade ${pin.name} to ${advisory.fixed} or later.`,
      });
    }
  return out;
}

/** The audit commands that fit the manifests found, to run with the command tool after approval. */
export function auditCommands(manifests: readonly string[]): string[] {
  const names = manifests.map((path) => basename(path));
  return [
    ...(names.some((n) => n.startsWith("package")) ? ["npm audit"] : []),
    ...(names.some((n) => n.startsWith("requirements")) ? ["pip-audit -r requirements.txt"] : []),
  ];
}

export const readPins = (base: string, manifests: readonly string[]): Pin[] =>
  manifests.flatMap((path) => {
    try {
      return pinsOf(path, readFileSync(join(base, path), "utf8"));
    } catch {
      return [];
    }
  });
