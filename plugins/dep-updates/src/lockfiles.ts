import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The ecosystem names OSV knows. */
export type OsvEcosystem = "npm" | "crates.io" | "PyPI" | "Go";
export interface Pkg {
  readonly ecosystem: OsvEcosystem;
  readonly name: string;
  readonly version: string;
}

const LOCKFILE_BYTES = 20_000_000;
const VERSION = /^\d+(?:\.\d+)*/u;
const unquote = (text: string) => text.trim().replace(/^["']|["']$/gu, "");

function packageLock(text: string): Pkg[] {
  const json = JSON.parse(text) as {
    packages?: Record<string, { version?: unknown; link?: unknown }>;
    dependencies?: Record<string, { version?: unknown; dependencies?: unknown }>;
  };
  const found: Pkg[] = [];
  for (const [key, entry] of Object.entries(json.packages ?? {})) {
    const name = key.split("node_modules/").at(-1);
    if (key !== "" && name && typeof entry.version === "string" && entry.link !== true)
      found.push({ ecosystem: "npm", name, version: entry.version });
  }
  // Lockfile version 1 nests `dependencies` instead of listing `packages`.
  const walk = (table: typeof json.dependencies) => {
    for (const [name, entry] of Object.entries(table ?? {})) {
      if (typeof entry.version === "string")
        found.push({ ecosystem: "npm", name, version: entry.version });
      walk(entry.dependencies as typeof json.dependencies);
    }
  };
  if (json.packages === undefined) walk(json.dependencies);
  return found;
}

/** `packages:` keys of every pnpm lockfile version (`name@1.2.3`, `/name@1.2.3(peer@1)`, `/name/1.2.3_peer`). */
function pnpmLock(text: string): Pkg[] {
  const found: Pkg[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (/^\S/u.test(line)) inside = /^packages:\s*$/u.test(line);
    const key = inside ? /^ {2}(\S.*):\s*$/u.exec(line)?.[1] : undefined;
    if (key === undefined) continue;
    const raw = unquote(key);
    // v5 keys read `/name/1.2.3_peer`; later ones `name@1.2.3`, with `(peer@1)` suffixes from v6 on.
    const old = /^\/((?:@[^/]+\/)?[^/@]+)\/(\d[^/_]*)/u.exec(raw);
    const spec = raw.replace(/^\//u, "").replace(/\(.*$/u, "");
    const at = spec.lastIndexOf("@");
    const [name, version] = old
      ? [old[1] as string, old[2] as string]
      : [spec.slice(0, at), spec.slice(at + 1)];
    if (name && VERSION.test(version)) found.push({ ecosystem: "npm", name, version });
  }
  return found;
}

/** Yarn classic (`version "1.2.3"`) and Berry (`version: 1.2.3`); workspace, patch and git entries are left out. */
function yarnLock(text: string): Pkg[] {
  const found: Pkg[] = [];
  for (const block of text.split(/\n\n+/u)) {
    const lines = block.split("\n").filter((line) => !line.startsWith("#"));
    const header = lines[0] ?? "";
    const version = /^ {2}version:?\s+"?([^"\s]+)"?\s*$/mu.exec(block)?.[1];
    if (!header.endsWith(":") || header.startsWith(" ") || version === undefined) continue;
    const spec = unquote(header.slice(0, -1).split(",")[0] ?? "");
    const at = spec.lastIndexOf("@");
    const range = spec.slice(at + 1);
    const plain = !range.includes(":") || range.startsWith("npm:");
    if (at > 0 && plain && VERSION.test(version))
      found.push({ ecosystem: "npm", name: spec.slice(0, at), version });
  }
  return found;
}

/** `[[package]]` tables; `keep` decides from the table's own lines whether a registry release is meant. */
function tomlPackages(
  text: string,
  ecosystem: OsvEcosystem,
  keep: (block: string) => boolean,
): Pkg[] {
  const found: Pkg[] = [];
  for (const table of text.split(/^\[\[package\]\]\s*$/mu).slice(1)) {
    const block = table.split(/^\[/mu)[0] ?? "";
    const name = /^name\s*=\s*"([^"]+)"/mu.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/mu.exec(block)?.[1];
    if (name && version && keep(block)) found.push({ ecosystem, name, version });
  }
  return found;
}

/** go.sum lists each module version twice (its tree and its go.mod); only the tree line is read. */
function goSum(text: string): Pkg[] {
  const found: Pkg[] = [];
  for (const line of text.split("\n")) {
    const match = /^(\S+) v([^\s/]+) h1:/u.exec(line);
    if (match)
      found.push({ ecosystem: "Go", name: match[1] as string, version: match[2] as string });
  }
  return found;
}

const PARSERS: readonly [file: string, parse: (text: string) => Pkg[]][] = [
  ["package-lock.json", packageLock],
  ["pnpm-lock.yaml", pnpmLock],
  ["yarn.lock", yarnLock],
  [
    "Cargo.lock",
    (text) => tomlPackages(text, "crates.io", (b) => /^source\s*=\s*"registry\+/mu.test(b)),
  ],
  ["poetry.lock", (text) => tomlPackages(text, "PyPI", () => true)],
  [
    "uv.lock",
    (text) => tomlPackages(text, "PyPI", (b) => /^source\s*=\s*\{\s*registry\b/mu.test(b)),
  ],
  ["go.sum", goSum],
];
export const LOCKFILES = PARSERS.map(([file]) => file);

export interface Locked {
  /** The files read. */
  readonly files: readonly string[];
  readonly packages: readonly Pkg[];
  /** Changes whenever any of the files does. */
  readonly digest: string;
  /** Files that exist but could not be read. */
  readonly problems: readonly string[];
}

/** Every release the workspace's lockfiles pin, once each. A file that cannot be read is reported, not guessed at. */
export function readLockfiles(workspace: string): Locked {
  const hash = createHash("sha256");
  const files: string[] = [];
  const problems: string[] = [];
  const unique = new Map<string, Pkg>();
  for (const [file, parse] of PARSERS) {
    const path = join(workspace, file);
    if (!existsSync(path)) continue;
    try {
      if (statSync(path).size > LOCKFILE_BYTES) throw new Error("larger than 20 MB");
      const text = readFileSync(path, "utf8");
      for (const pkg of parse(text))
        unique.set(`${pkg.ecosystem}\0${pkg.name}\0${pkg.version}`, pkg);
      hash.update(`${file}\0${text}\0`);
      files.push(file);
    } catch (error) {
      problems.push(`${file}: ${(error as Error).message}`.slice(0, 200));
    }
  }
  return { files, packages: [...unique.values()], digest: hash.digest("hex"), problems };
}
