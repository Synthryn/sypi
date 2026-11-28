import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jumpOf } from "./semver.ts";

export interface Declared {
  readonly name: string;
  /** The version in Cargo.lock, else the requirement in Cargo.toml without its operator. */
  readonly current: string;
  readonly kind: string;
}

const read = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");
const KIND: Readonly<Record<string, string>> = {
  dependencies: "",
  "dev-dependencies": "dev",
  "build-dependencies": "build",
  "workspace.dependencies": "",
};

/** The crate versions Cargo.lock pins; a crate locked twice keeps its newest version. */
export function locked(lock: string): Map<string, string> {
  const versions = new Map<string, string>();
  for (const block of lock.split(/^\[\[package\]\]\s*$/mu).slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/mu.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/mu.exec(block)?.[1];
    if (!name || !version) continue;
    const known = versions.get(name);
    if (known === undefined || jumpOf(known, version) !== "") versions.set(name, version);
  }
  return versions;
}

/**
 * The registry dependencies Cargo.toml declares (its own tables and the workspace's): path and git
 * dependencies are left out. Only what a line-by-line read finds: inline tables spanning lines are
 * not followed, and the real tool (`cargo outdated`) is preferred whenever it is installed.
 */
export function declared(workspace: string): Declared[] {
  const lock = locked(read(join(workspace, "Cargo.lock")));
  const found = new Map<string, Declared>();
  let kind: string | undefined;
  let table = "";
  const note = (name: string, requirement: string, given: string | undefined) => {
    const version = /(\d+(?:\.\d+){0,2}[^\s"',]*)/u.exec(requirement)?.[1];
    if (kind === undefined || !version) return;
    const crate = given ?? name;
    found.set(crate, { name: crate, current: lock.get(crate) ?? version, kind });
  };
  for (const raw of read(join(workspace, "Cargo.toml")).split("\n")) {
    const line = raw.replace(/\s+#.*$/u, "").trim();
    const header = /^\[+([^\]]+)\]+$/u.exec(line)?.[1]?.trim();
    if (header !== undefined) {
      const match =
        /^(?:target\..+\.)?((?:workspace\.)?(?:dev-|build-)?dependencies)(?:\.(.+))?$/u.exec(
          header,
        );
      kind = match?.[1] === undefined ? undefined : KIND[match[1]];
      table = match?.[2]?.replace(/^["']|["']$/gu, "") ?? "";
      continue;
    }
    if (kind === undefined) continue;
    if (table !== "") {
      // A `[dependencies.name]` table: its `version` line names the requirement.
      const version = /^version\s*=\s*"([^"]+)"/u.exec(line)?.[1];
      if (version) note(table, version, undefined);
      continue;
    }
    const simple = /^([\w-]+)\s*=\s*"([^"]+)"$/u.exec(line);
    if (simple) note(simple[1] ?? "", simple[2] ?? "", undefined);
    const inline = /^([\w-]+)\s*=\s*\{(.*)\}$/u.exec(line);
    if (!inline) continue;
    const fields = inline[2] ?? "";
    if (/\b(?:path|git)\s*=/u.test(fields)) continue;
    note(
      inline[1] ?? "",
      /\bversion\s*=\s*"([^"]+)"/u.exec(fields)?.[1] ?? "",
      /\bpackage\s*=\s*"([^"]+)"/u.exec(fields)?.[1],
    );
  }
  return [...found.values()];
}

/** The newest release in a crates.io `GET /api/v1/crates/<name>` body (which may be cut short). */
export function latestOf(body: string): string {
  return (
    /"max_stable_version"\s*:\s*"([^"]+)"/u.exec(body)?.[1] ??
    /"max_version"\s*:\s*"([^"]+)"/u.exec(body)?.[1] ??
    /"newest_version"\s*:\s*"([^"]+)"/u.exec(body)?.[1] ??
    ""
  );
}
