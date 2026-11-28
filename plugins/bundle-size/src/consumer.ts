import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import { BaselineStore } from "./baseline.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { analyse, fit, over, reportLines, type Analysis } from "./report.ts";
import { Refusal, Sources } from "./sources.ts";
import { treemap } from "./treemap.ts";

export { Refusal };

type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

/** The read-only `bundle.report` tool and what the panel reads from the workspace. */
export class Bundles {
  private serial = 0;
  readonly sources: Sources;
  readonly baselines: BaselineStore;

  constructor(
    readonly host: Host,
    workspace: string,
    private readonly dataDirectory: string,
  ) {
    this.sources = new Sources(workspace);
    this.baselines = new BaselineStore(join(dataDirectory, "baseline"));
  }

  /** Reads the build (the named file or folder, else the first one found) and compares it with the baseline. */
  analyse(config: Configuration, source: string | undefined, withBaseline = true): Analysis {
    const bundle = this.sources.load(config, source);
    return analyse(
      bundle,
      withBaseline ? this.baselines.load() : undefined,
      config,
      this.sources.workspace,
    );
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled) throw new Refusal("The bundle report is turned off in its settings.");
    const { source, top, compare } = argumentsOf(input, ["source", "top", "compare"]);
    if (
      source !== undefined &&
      (typeof source !== "string" || source.length > 512 || source.includes("\0"))
    )
      throw new Refusal("Invalid source");
    if (
      top !== undefined &&
      (typeof top !== "number" || !Number.isSafeInteger(top) || top < 1 || top > 50)
    )
      throw new Refusal("Invalid top: a whole number from 1 to 50");
    if (compare !== undefined && typeof compare !== "boolean")
      throw new Refusal("Invalid compare: true or false");
    const analysis = this.analyse(config, source, compare !== false);
    const shown = fit(reportLines(analysis, config, top ?? config.topModules));
    const { bundle } = analysis;
    return {
      text: shown.text,
      format: bundle.format,
      source: bundle.source,
      totalBytes: bundle.total,
      gzipBytes: bundle.gzip ?? -1,
      brotliBytes: bundle.brotli ?? -1,
      baseline: analysis.baseline !== undefined,
      overBudget: over(analysis),
      truncated: shown.truncated,
    };
  }

  /** Draws the treemap into the plugin's data folder; only the newest few pictures stay. */
  picture(analysis: Analysis, config: Configuration): string {
    const directory = join(this.dataDirectory, "treemap");
    mkdirSync(directory, { recursive: true });
    const path = join(
      directory,
      `bundle-${String(Date.now()).padStart(15, "0")}-${++this.serial}.png`,
    );
    const changes = analysis.comparison
      ? new Map(analysis.comparison.changes.map((change) => [change.path, change]))
      : undefined;
    writeFileSync(path, treemap(analysis.bundle, config, changes).png);
    const old = readdirSync(directory)
      .filter((file) => file.startsWith("bundle-"))
      .toSorted();
    for (const file of old.slice(0, Math.max(0, old.length - config.keepImages)))
      rmSync(join(directory, file), { force: true });
    return path;
  }
}
