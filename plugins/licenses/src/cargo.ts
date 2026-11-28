import { homedir } from "node:os";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { describe, licenseFile, names, readText, shown } from "./fsx.ts";
import type { Budget, Package } from "./types.ts";

interface Locked {
  readonly name: string;
  readonly version: string;
}

/** The registry and git crates of a Cargo.lock; the workspace's own crates have no `source`. */
export function lockedCrates(lock: string): Locked[] {
  return lock
    .split("[[package]]")
    .slice(1)
    .flatMap((block) => {
      const field = (key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "mu").exec(block)?.[1];
      const name = field("name");
      const version = field("version");
      return name && version && field("source") ? [{ name, version }] : [];
    });
}

/** `version`, `license` and `license-file` of the [package] table of a Cargo.toml. */
export function crateLicense(toml: string): { version: string; license: string; file: string } {
  const table = /^\[package\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/mu.exec(toml)?.[1] ?? "";
  const field = (key: string) =>
    new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "mu").exec(table)?.[1] ?? "";
  return { version: field("version"), license: field("license"), file: field("license-file") };
}

/** The crate names Cargo.toml asks for in its dependency tables. */
export function crateDependencies(toml: string): Set<string> {
  const out = new Set<string>();
  let inside = false;
  for (const line of toml.split("\n")) {
    const heading = /^\s*\[([^\]]+)\]/u.exec(line)?.[1];
    if (heading !== undefined) {
      const table = /^(?:[\w-]+\.)?(?:dev-|build-)?dependencies(?:\.([\w-]+))?$/u.exec(heading);
      inside = table !== null && table[1] === undefined;
      if (table?.[1]) out.add(table[1]);
      continue;
    }
    const name = /^\s*([\w-]+)\s*(?:=|\.)/u.exec(line)?.[1];
    if (inside && name) out.add(name);
  }
  return out;
}

/** Crates of the workspace's Cargo.lock, read from the cargo registry (or ./vendor) where they were downloaded. */
export async function scanCargo(
  root: string,
  config: Configuration,
  budget: Budget,
): Promise<{ packages: Package[]; notes: string[] }> {
  const lock = await readText(join(root, "Cargo.lock"), 4_000_000);
  if (lock === "") return { packages: [], notes: [] };
  const home = config.cargoHome || process.env["CARGO_HOME"] || join(homedir(), ".cargo");
  const sources = [join(root, "vendor")];
  for (const index of await names(join(home, "registry", "src")))
    sources.push(join(home, "registry", "src", index));
  const direct = crateDependencies(await readText(join(root, "Cargo.toml")));
  const packages: Package[] = [];
  let missing = 0;
  for (const crate of lockedCrates(lock)) {
    if (!budget.take()) break;
    let found: { dir: string; license: string; file: string } | undefined;
    for (const source of sources)
      for (const candidate of [`${crate.name}-${crate.version}`, crate.name]) {
        const dir = join(source, candidate);
        const toml = found ? "" : await readText(join(dir, "Cargo.toml"));
        const meta = crateLicense(toml);
        if (toml !== "" && meta.version === crate.version) found = { dir, ...meta };
      }
    if (!found) {
      missing++;
      continue;
    }
    const named = found.file === "" ? "" : join(found.dir, found.file);
    const file =
      named !== "" && (await readText(named, 1)) !== "" ? named : await licenseFile(found.dir);
    packages.push(
      await describe(
        {
          name: crate.name,
          version: crate.version,
          ecosystem: "cargo",
          direct: direct.has(crate.name),
          dir: shown(root, found.dir),
        },
        found.license,
        file,
      ),
    );
  }
  return {
    packages,
    notes:
      missing > 0
        ? [`${missing} crates in Cargo.lock are not downloaded (cargo fetch) and are not listed.`]
        : [],
  };
}
