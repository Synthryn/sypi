import type { PluginHostJson } from "sypi/sdk/host";
import type { Listing, Pulled } from "./api.ts";
import type { Configuration } from "./config.ts";
import { isRecord } from "./guards.ts";
import { Refusal } from "./host.ts";
import { bytes, day, tokens, type Details, type Model, type Running } from "./parse.ts";

/** What every tool answers: a one-line summary, a table, and text for what does not fit a table. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  readonly status: "ok" | "partial" | "refused" | "failed";
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  readonly notes: string[];
  readonly truncated: boolean;
  readonly count: number;
}

const base = { columns: [], rows: [], text: "", notes: [], truncated: false, count: 0 };

export const refused = (type: string, summary: string): Result => ({
  ...base,
  type,
  summary: summary.slice(0, 512),
  status: "refused",
});

/** The input's keys, each checked against what the tool takes. */
export function argumentsOf(
  input: PluginHostJson,
  known: readonly string[],
): Record<string, unknown> {
  if (!isRecord(input)) throw new Refusal("The input must be an object.");
  for (const key of Object.keys(input))
    if (!known.includes(key)) throw new Refusal(`Unknown input ${key}.`);
  return input;
}

const COLUMNS = ["model", "size", "family", "params", "quant", "context", "running"];

const SERVER = { ollama: "Ollama", openai: "OpenAI-compatible" } as const;

const order = (config: Configuration) => (a: Model, b: Model) =>
  config.sortBy === "size"
    ? (b.size ?? 0) - (a.size ?? 0) || a.name.localeCompare(b.name)
    : config.sortBy === "modified"
      ? b.modified.localeCompare(a.modified) || a.name.localeCompare(b.name)
      : a.name.localeCompare(b.name);

/** What a model's row says about being loaded: its memory and the context it was loaded with. */
export function loadedAs(config: Configuration, run: Running | undefined): string {
  if (!run) return "";
  const parts = [bytes(run.size, config.sizeUnits)];
  if (run.context !== null) parts.push(`ctx ${tokens(run.context)}`);
  return parts.join(" · ");
}

/** The installed models as a table, in the order the setting asks for; the server column appears when two servers answer. */
export function listTable(
  config: Configuration,
  listing: Listing,
  server = "",
): { columns: string[]; rows: string[][] } {
  const models = listing.models.filter((model) => server === "" || model.server === server);
  const both = new Set(models.map((model) => model.server)).size > 1;
  return {
    columns: both ? [...COLUMNS, "server"] : COLUMNS,
    rows: models.toSorted(order(config)).map((model) => [
      model.name,
      bytes(model.size, config.sizeUnits),
      model.family,
      model.params,
      model.quant,
      tokens(model.context),
      loadedAs(
        config,
        listing.running.find((run) => run.name === model.name),
      ),
      ...(both ? [SERVER[model.server]] : []),
    ]),
  };
}

export function runningLine(config: Configuration, running: readonly Running[]): string {
  return running.length === 0
    ? "nothing is loaded"
    : `loaded: ${running.map((run) => `${run.name} (${bytes(run.size, config.sizeUnits)})`).join(", ")}`;
}

export function listResult(
  config: Configuration,
  listing: Listing,
  limit: number,
  server: string,
): Result {
  const { columns, rows } = listTable(config, listing, server);
  const total = bytes(
    listing.models.reduce((sum, model) => sum + (model.size ?? 0), 0),
    config.sizeUnits,
  );
  return {
    ...base,
    type: "models",
    summary: `${rows.length} installed model${rows.length === 1 ? "" : "s"} (${total}); ${runningLine(config, listing.running)}`,
    status: "ok",
    columns,
    rows: rows.slice(0, limit),
    notes: listing.notes,
    truncated: rows.length > limit || listing.truncated,
    count: rows.length,
  };
}

export function runningResult(config: Configuration, running: readonly Running[]): Result {
  return {
    ...base,
    type: "running",
    summary: running.length === 0 ? "No model is loaded." : runningLine(config, running),
    status: "ok",
    columns: ["model", "memory", "gpu", "context", "unloads"],
    rows: running.map((run) => [
      run.name,
      bytes(run.size, config.sizeUnits),
      run.size === 0 ? "" : `${Math.round((run.vram / run.size) * 100)}%`,
      tokens(run.context),
      run.expires.replace("T", " ").slice(0, 19),
    ]),
    count: running.length,
  };
}

/** Facts about one model as lines of text. */
export function detailLines(
  config: Configuration,
  model: Model,
  details: Details | undefined,
): string[] {
  const context = details?.context ?? model.context;
  return [
    `${model.name} (${SERVER[model.server]})`,
    `Size: ${bytes(model.size, config.sizeUnits) || "unknown"}`,
    `Family: ${model.family || details?.family || "unknown"}, ${model.params || details?.params || "?"} parameters, ${model.quant || details?.quant || "?"}${model.format ? `, ${model.format}` : ""}`,
    `Context length: ${context === null ? "unknown" : `${tokens(context)} tokens`}`,
    ...(details?.capabilities.length ? [`Capabilities: ${details.capabilities.join(", ")}`] : []),
    ...(model.modified === "" ? [] : [`Modified: ${day(model.modified)}`]),
    ...(details?.parameters ? [`Parameters:\n${details.parameters}`] : []),
    ...(details?.template ? [`Template:\n${details.template}`] : []),
    ...(details?.cut
      ? [
          "The server's answer was cut at the host's size cap (a long license comes first), so later fields may be missing.",
        ]
      : []),
  ];
}

export function detailResult(
  config: Configuration,
  model: Model,
  details: Details | undefined,
  running: Running | undefined,
): Result {
  return {
    ...base,
    type: "model",
    summary: `${model.name}: ${model.params || "?"} ${model.quant}, ${bytes(model.size, config.sizeUnits) || "size unknown"}${running ? `, loaded (${loadedAs(config, running)})` : ""}`,
    status: "ok",
    text: detailLines(config, model, details).join("\n").slice(0, 12000),
    count: 1,
  };
}

export const pullResult = (name: string, outcome: Pulled, job: string): Result => ({
  ...base,
  type: "pull",
  summary: `${name}: ${outcome.message}`.slice(0, 512),
  status: outcome.status,
  text: job === "" ? "" : `Job ${job} in the Jobs tray.`,
  count: outcome.status === "ok" ? 1 : 0,
});

export const removeResult = (name: string): Result => ({
  ...base,
  type: "remove",
  summary: `Removed ${name}.`,
  status: "ok",
  count: 1,
});
