import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Baseline } from "./analysis.ts";
import type { Bundle } from "./sources.ts";

/** Modules kept in a baseline; a bigger build keeps its biggest ones. */
const KEPT = 5000;

/** The saved build lives in the plugin's data folder; `-1` stands for an unmeasured size. */
export class BaselineStore {
  private readonly file: string;
  constructor(private readonly directory: string) {
    this.file = join(directory, "baseline.json");
  }

  save(bundle: Bundle, now: number): Baseline {
    const biggest = bundle.modules.toSorted((a, b) => b.bytes - a.bytes).slice(0, KEPT);
    mkdirSync(this.directory, { recursive: true });
    writeFileSync(
      this.file,
      JSON.stringify({
        version: 1,
        savedAt: now,
        source: bundle.source,
        total: bundle.total,
        gzip: bundle.gzip ?? -1,
        brotli: bundle.brotli ?? -1,
        capped: bundle.modules.length > KEPT,
        modules: biggest.map((module) => [module.path, module.bytes]),
      }),
    );
    return this.load() as Baseline;
  }

  load(): Baseline | undefined {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      return undefined;
    }
    if (typeof json !== "object" || json === null) return undefined;
    const { version, savedAt, source, total, gzip, brotli, capped, modules } = json as Record<
      string,
      unknown
    >;
    if (
      version !== 1 ||
      typeof savedAt !== "number" ||
      typeof source !== "string" ||
      typeof total !== "number" ||
      typeof gzip !== "number" ||
      typeof brotli !== "number" ||
      typeof capped !== "boolean" ||
      !Array.isArray(modules)
    )
      return undefined;
    const kept = new Map<string, number>();
    for (const entry of modules)
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number")
        kept.set(entry[0], entry[1]);
    return {
      savedAt,
      source,
      total,
      gzip: gzip < 0 ? undefined : gzip,
      brotli: brotli < 0 ? undefined : brotli,
      modules: kept,
      capped,
    };
  }

  clear(): boolean {
    const had = this.load() !== undefined;
    rmSync(this.file, { force: true });
    return had;
  }
}
