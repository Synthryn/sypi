import type { PluginHostJson } from "sypi/sdk/host";
import { display, Refusal, sinceOf } from "./cli.ts";
import { LEVELS, type Configuration, type Source } from "./config.ts";
import { parseLine, redactor, type Level } from "./parse.ts";
import { blank, shape, type Result } from "./result.ts";
import { admits, matcher, search, type Found } from "./search.ts";
import { followArgv, gather, filesOf, type Chunk } from "./sources.ts";

/** What a search call says; every field is optional. */
export interface Ask {
  source?: string;
  query?: string;
  regex?: string;
  since?: string;
  level?: Level | "any";
  limit?: number;
  group?: boolean;
  context?: number;
}

export interface Done {
  readonly result: Result;
  readonly found: Found;
  readonly sources: readonly string[];
}

/** The lines a tail lets through: those that match, redacted. */
export type LineFilter = (line: string) => string | undefined;

function compile(text: string): RegExp {
  if (text.length > 200) throw new Refusal("regex is longer than 200 characters");
  try {
    return new RegExp(text, "iu");
  } catch (error) {
    throw new Refusal(`regex is not valid: ${String(error).slice(0, 200)}`);
  }
}

/** Reads the configured sources in the workspace and searches them. */
export class Engine {
  constructor(
    readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The sources a call names: one by name, `all`, or the first when it says nothing. */
  pick(config: Configuration, name: string | undefined): Source[] {
    if (!config.enabled) throw new Refusal("The logs-search plugin is turned off in its settings.");
    const [first] = config.sources;
    if (!first)
      throw new Refusal(
        "No log sources are configured. Add one under `sources` in the plugin settings.",
      );
    if (name === undefined) return [first];
    if (name === "all") return [...config.sources];
    const found = config.sources.find((source) => source.name === name);
    if (!found)
      throw new Refusal(
        `No source named "${name}". Configured: ${config.sources.map((s) => s.name).join(", ")}.`,
      );
    return [found];
  }

  /** The call's level: its own, else any level for a text search, else the setting. */
  level(config: Configuration, ask: Ask): Level | "any" {
    const chosen =
      ask.level ?? (ask.query !== undefined || ask.regex !== undefined ? "any" : config.level);
    if (!(LEVELS as readonly string[]).includes(chosen))
      throw new Refusal(`level is one of ${LEVELS.join(", ")}`);
    return chosen;
  }

  private text(ask: Ask): { text: string | undefined; regex: RegExp | undefined } {
    if (ask.query !== undefined && ask.regex !== undefined)
      throw new Refusal("Give either query or regex, not both.");
    return { text: ask.query, regex: ask.regex === undefined ? undefined : compile(ask.regex) };
  }

  async search(
    config: Configuration,
    ask: Ask,
    remainingMs?: number,
    signal?: AbortSignal,
  ): Promise<Done> {
    const sources = this.pick(config, ask.source);
    const { text, regex } = this.text(ask);
    const now = this.clock();
    const sinceAt = ask.since === undefined ? undefined : sinceOf(ask.since, now);
    const level = this.level(config, ask);
    const grouped = ask.group ?? config.groupRepeats;
    const limit = ask.limit ?? config.limit;
    const chunks: Chunk[] = [];
    const notes: string[] = [];
    let truncated = false;
    for (const source of sources) {
      const got = await gather(source, {
        config,
        workspace: this.workspace,
        now,
        sinceAt,
        remainingMs,
        signal,
      });
      chunks.push(...got.chunks);
      notes.push(...got.notes);
      truncated ||= got.truncated;
    }
    const found = search(
      chunks,
      {
        text,
        regex,
        level,
        sinceAt,
        group: grouped,
        context: ask.context ?? config.contextLines,
        limit,
      },
      config.redact ? redactor(config.redactPatterns) : (line) => line,
      now,
    );
    const names = sources.map((source) => source.name);
    const result = shape({ found, grouped, limit, sources: names, notes, truncated }, config);
    return { result, found, sources: names };
  }

  /** What `logs.sources` lists. */
  async list(config: Configuration): Promise<Result> {
    if (!config.enabled) throw new Refusal("The logs-search plugin is turned off in its settings.");
    const rows: string[][] = [];
    for (const source of config.sources)
      rows.push([
        source.name,
        source.kind,
        source.target,
        source.kind === "file"
          ? `${(await filesOf(source, config, this.workspace)).length} files`
          : "",
      ]);
    return blank({
      type: "sources",
      source: config.sources.map((source) => source.name).join(", "),
      columns: ["name", "kind", "target", "found"],
      rows,
      summary: rows.length === 0 ? "No log sources are configured." : `${rows.length} log sources.`,
    });
  }

  /** The command a tail runs and the filter its output passes through. */
  async tail(
    config: Configuration,
    ask: Ask,
  ): Promise<{ argv: string[]; shown: string; source: Source; filter: LineFilter }> {
    const [source, ...more] = this.pick(config, ask.source);
    if (!source || more.length > 0) throw new Refusal("A tail follows one source: name it.");
    const files =
      source.kind === "file" ? (await filesOf(source, config, this.workspace)).slice(0, 5) : [];
    if (source.kind === "file" && files.length === 0)
      throw new Refusal(`${source.name}: no file matches ${source.target}`);
    const argv = followArgv(source, config, files);
    const { text, regex } = this.text(ask);
    const level = ask.level ?? "any";
    const matches = matcher(text, regex);
    const redact = config.redact ? redactor(config.redactPatterns) : (line: string) => line;
    const filter: LineFilter = (line) => {
      const clean = redact(line);
      if (line.startsWith("==> ")) return clean;
      if (!matches(clean)) return undefined;
      return admits(
        parseLine(clean, this.clock(), source.kind === "macos" ? "macos" : "plain"),
        level,
      )
        ? clean
        : undefined;
    };
    return { argv, shown: display(argv), source, filter };
  }
}

export const json = (value: Result): PluginHostJson => value as unknown as PluginHostJson;
