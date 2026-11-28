import type { Configuration } from "./config.ts";
import { scanCargo } from "./cargo.ts";
import { scanGo } from "./go.ts";
import { scanNpm } from "./npm.ts";
import { scanPython } from "./python.ts";
import { Budget, type Package, type Scan } from "./types.ts";

/** Reads the installed dependencies of the workspace, offline. */
export async function scan(root: string, config: Configuration, now: () => number): Promise<Scan> {
  const budget = new Budget(config.maxPackages, now() + config.timeoutSeconds * 1000, now);
  const packages: Package[] = [];
  const notes: string[] = [];
  for (const ecosystem of config.ecosystems) {
    if (ecosystem === "npm") packages.push(...(await scanNpm(root, config, budget)));
    else if (ecosystem === "python") packages.push(...(await scanPython(root, config, budget)));
    else {
      const done = await (ecosystem === "cargo" ? scanCargo : scanGo)(root, config, budget);
      packages.push(...done.packages);
      notes.push(...done.notes);
    }
  }
  if (budget.truncated)
    notes.push(
      `The scan stopped at ${packages.length} packages: raise maxPackages or timeoutSeconds in the plugin settings.`,
    );
  packages.sort(
    (a, b) =>
      a.ecosystem.localeCompare(b.ecosystem) ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version),
  );
  return { packages, notes, truncated: budget.truncated, at: now() };
}

/** Reuses a scan for `cacheSeconds`; `fresh` always rescans. Nothing runs between calls. */
export class Inventory {
  private cached: { key: string; scan: Scan } | undefined;
  constructor(
    readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  async get(config: Configuration, fresh = false): Promise<Scan> {
    const key = JSON.stringify([
      config.ecosystems,
      config.excludeFolders,
      config.maxDepth,
      config.maxPackages,
      config.timeoutSeconds,
      config.cargoHome,
      config.goModCache,
    ]);
    const known = this.cached;
    if (!fresh && known?.key === key && this.now() - known.scan.at < config.cacheSeconds * 1000)
      return known.scan;
    const done = await scan(this.root, config, this.now);
    this.cached = { key, scan: done };
    return done;
  }
}
