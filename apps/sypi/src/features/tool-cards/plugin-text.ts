import type { ToolsConfig } from "../../config/domains/tools.ts";
import { summarizeJson } from "../../text/summary.ts";

/** What the subagents package appends to every line: limits as JSON, then fixed guidance. */
const DISCLOSURE =
  / *;? *Effective limits: \{[^}]*(?:\}\.(?: One level; parent joins; Stop cascades; no automatic resume\.)?)?/u;
const STARTING = /^Starting (\d+) subagents?\.?/u;
const TITLE = /^([\w.-]+) \u00b7 ([\s\S]*)$/u;

export interface PluginText {
  /** The words a person reads: the package's line without its bookkeeping. */
  readonly text: string;
  /** The bookkeeping (limits and guidance) as words; empty when the line had none. */
  readonly details: string;
}

/** A package's tool text set as plain words, with its limits and guidance split off. */
export function pluginText(raw: string, t: Pick<ToolsConfig, "pluginParallel">): PluginText {
  const found = DISCLOSURE.exec(raw);
  const stripped =
    found === null ? raw : raw.slice(0, found.index) + raw.slice(found.index + found[0].length);
  const text = summarizeJson(stripped.trim()).replace(STARTING, (_, n: string) =>
    t.pluginParallel.replace("{n}", n),
  );
  return { text, details: found === null ? "" : summarizeJson(found[0]).replace(/^[ ;]+/u, "") };
}

/** How many agents a starting-parallel line says it runs; `undefined` for any other line. */
export const batchSize = (text: string): number | undefined => {
  const found = STARTING.exec(text);
  return found === null ? undefined : Number(found[1]);
};

/** The role labels of a finished parallel result's `[1/3 Scout: completed]` headers, in order. */
export const delegatedLabels = (output: string): string[] =>
  [...output.matchAll(/^\[\d+\/\d+ (.+?): \w+\]$/gmu)].map((found) => found[1] ?? "");

/** `subagents · Scout: completed` -> the package and what it said; the whole title when unnamed. */
export function pluginTitle(text: string): { readonly pkg: string; readonly rest: string } {
  const found = TITLE.exec(text);
  return found === null ? { pkg: "", rest: text } : { pkg: found[1] ?? "", rest: found[2] ?? "" };
}

/** `subagents` -> `Subagents`. */
export const packageName = (id: string): string =>
  id.charAt(0).toUpperCase() + id.slice(1).replaceAll(/[-_.]+/gu, " ");
