import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import { Analyzer, type Report } from "./analyze.ts";
import { barChart, type Bar } from "./chart.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { LANGUAGE_IDS } from "./languages.ts";
import { find, hotspots, only, totals } from "./rank.ts";
import { fileLines, fit, VIEWS, viewLines, type View } from "./text.ts";

/** A call or command the plugin turns down with words the person or the model can act on. */
export class Refusal extends Error {}

type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

const whole = (
  value: PluginHostJson | undefined,
  name: string,
  max: number,
): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max)
    throw new Refusal(`Invalid ${name}: a whole number from 1 to ${max}`);
  return value;
};

/** The read-only `metrics.query` tool and what the panel reads from the workspace. */
export class Metrics {
  private serial = 0;
  private readonly analyzer: Analyzer;

  constructor(
    readonly host: Host,
    readonly workspace: string,
    private readonly dataDirectory: string,
  ) {
    this.analyzer = new Analyzer(workspace);
  }

  report(config: Configuration, days: number = config.churnDays): Report {
    return this.analyzer.report(config, days);
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled) throw new Refusal("Code metrics are turned off in their settings.");
    const { view, file, language, days, limit } = argumentsOf(input, [
      "view",
      "file",
      "language",
      "days",
      "limit",
    ]);
    if (view !== undefined && (typeof view !== "string" || !VIEWS.includes(view as View)))
      throw new Refusal(`Invalid view: ${VIEWS.join(", ")}`);
    if (
      file !== undefined &&
      (typeof file !== "string" || file.length > 512 || file.includes("\0"))
    )
      throw new Refusal("Invalid file");
    if (
      language !== undefined &&
      (typeof language !== "string" || !LANGUAGE_IDS.includes(language))
    )
      throw new Refusal(`Invalid language: ${LANGUAGE_IDS.join(", ")}`);
    const window = whole(days, "days", 3650) ?? config.churnDays;
    const rows =
      whole(limit, "limit", config.listRows) ?? Math.min(config.topRows, config.listRows);
    const report = this.report(config, window);
    const sum = totals(report);
    const answer = (lines: string[]) => ({
      ...fit(lines),
      files: sum.files,
      codeLines: sum.code,
      hotspots: hotspots(report).length,
    });
    if (file !== undefined && file.trim() !== "") {
      const found = find(report, file.trim());
      if (found.entry === undefined)
        throw new Refusal(
          `${file} is not measured (languages, include, exclude and maxFiles decide which files are).${
            found.candidates.length > 0 ? ` Did you mean: ${found.candidates.join(", ")}?` : ""
          }`,
        );
      return answer(fileLines(found.entry, report, config, rows));
    }
    const shown = only(report, language);
    return {
      ...fit(viewLines((view as View | undefined) ?? "overview", shown, config, rows)),
      files: totals(shown).files,
      codeLines: totals(shown).code,
      hotspots: hotspots(shown).length,
    };
  }

  /** Draws the bars into the plugin's data folder; only the newest few pictures stay. */
  picture(bars: readonly Bar[], config: Configuration): string {
    const directory = join(this.dataDirectory, "charts");
    mkdirSync(directory, { recursive: true });
    const path = join(
      directory,
      `metrics-${String(Date.now()).padStart(15, "0")}-${++this.serial}.png`,
    );
    writeFileSync(path, barChart(bars, config).png);
    const old = readdirSync(directory)
      .filter((file) => file.startsWith("metrics-"))
      .toSorted();
    for (const file of old.slice(0, Math.max(0, old.length - config.keepImages)))
      rmSync(join(directory, file), { force: true });
    return path;
  }
}
