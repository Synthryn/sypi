import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import {
  AddressError,
  clipText,
  lineRange,
  listing,
  type AddressEntry,
  type AddressRun,
} from "./types.ts";
import type { AddressKindSpec } from "./spec.ts";

const MAX_TEXT_BYTES = 64 * 1024;

export interface PluginInfo {
  readonly id: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly state: string;
  readonly name: string;
  readonly commands: readonly string[];
  readonly tools: readonly { readonly id: string; readonly description: string }[];
  readonly hooks: readonly string[];
  readonly surfaces: readonly string[];
  readonly capabilities: readonly string[];
}

const pluginEntry = (plugin: PluginInfo): AddressEntry => ({
  path: plugin.id,
  detail: `${plugin.version}  ${plugin.enabled ? plugin.state : "disabled"}  ${plugin.name}`,
});

const section = (title: string, rows: readonly string[]): string[] =>
  rows.length === 0 ? [] : [`${title}:`, ...rows.map((row) => `  ${row}`)];

export function pluginsKind(installed: () => readonly PluginInfo[]): AddressKindSpec {
  return {
    kind: "plugins",
    summary: META_KINDS.plugins,
    backing: "generated",
    selector: "lines",
    async list() {
      return installed().map(pluginEntry);
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("plugins", await this.list(run));
      const plugin = installed().find((candidate) => candidate.id === id);
      if (plugin === undefined) throw new AddressError(`@plugins/${id}: not installed`);
      return lineRange(
        [
          `${plugin.name} (${plugin.id} ${plugin.version})`,
          `state: ${plugin.enabled ? plugin.state : "disabled"}`,
          ...section("commands", plugin.commands),
          ...section(
            "tools",
            plugin.tools.map((tool) => `${tool.id}  ${tool.description}`),
          ),
          ...section("hooks", plugin.hooks),
          ...section("client surfaces", plugin.surfaces),
          ...section("capabilities", plugin.capabilities),
        ].join("\n"),
        address.range,
      );
    },
  };
}

const PAGE = /^[a-z0-9][a-z0-9-]*$/u;

export function docsKind(directory: string | undefined): AddressKindSpec {
  const pages = async (): Promise<string[]> =>
    directory === undefined
      ? []
      : (await readdir(directory).catch(() => []))
          .filter((name) => name.endsWith(".md"))
          .map((name) => name.slice(0, -3))
          .toSorted();
  return {
    kind: "docs",
    summary: META_KINDS.docs,
    backing: "generated",
    selector: "lines",
    async list() {
      return (await pages()).map((page) => ({ path: page, detail: "documentation page" }));
    },
    async read(run, address) {
      const [page] = address.path;
      if (page === undefined) return listing("docs", await this.list(run));
      if (!PAGE.test(page) || directory === undefined || !(await pages()).includes(page))
        throw new AddressError(`@docs/${page}: no such page; @docs lists them`);
      const text = await readFile(join(directory, `${page}.md`), "utf8");
      return clipText(lineRange(text, address.range), MAX_TEXT_BYTES);
    },
  };
}

export function rulesKind(): AddressKindSpec {
  return {
    kind: "rules",
    summary: META_KINDS.rules,
    backing: "generated",
    selector: "lines",
    async list() {
      return [
        { path: "all", detail: "the composed rule text" },
        { path: "sources", detail: "the rule files that applied or were skipped" },
      ];
    },
    async read(run, address) {
      const [name] = address.path;
      const rules = await run.rules();
      if (name === undefined || name === "sources")
        return rules === undefined || rules.sources.length === 0
          ? "@rules: no rule file applies to this run"
          : rules.sources.map((source) => `${source.kind}  ${source.id}`).join("\n");
      if (name !== "all")
        throw new AddressError(`@rules/${name}: use @rules/all or @rules/sources`);
      return lineRange(rules?.text ?? "", address.range);
    },
  };
}

const GRAMMAR = [
  "Meta addresses: @kind/path?query:lines. The agent's own handles on things SyPi keeps.",
  "read: the text (a :lines selector picks lines); a bare @kind lists it. @kind/<entry> reads one entry.",
  "search: one address, a container (@out) or a glob (@out/*.md, @out/**/*.md) to search its entries.",
  "write, edit: only kinds marked writable below, only when the user allows model writes.",
  "command: an @file-backed argument becomes its real path; `> @out/dir/name` saves output as a scratch file (folders are made).",
  'Names with spaces are quoted: @"out/my notes.md":3-9. A file named like a kind is @./name.',
  "Lines (1-based, inclusive; same on plain file paths): :N, :N-M, :N+K (K lines), :N- (to the end), :-N (last N), comma lists :1-12,40,-15.",
  ":raw gives the text verbatim (no numbers, no skip notes) before or after the lines: :raw:5-9, :5-9:raw. ?key=value is the kind's own (see @session, @git).",
  "Plain files: JSON ?q=.a[0] with &offset=&limit=; SQLite db lists tables, db:table?limit=&offset=&where=&order=, db?q=SELECT ...; zip/tar/tar.gz list entries, a.zip:inner/path reads one.",
];

/** One tool as `@help/<tool>` shows it: its description and one topic per described parameter. */
export interface HelpTool {
  readonly name: string;
  readonly description: string;
  readonly topics: readonly { readonly name: string; readonly text: string }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The help of every tool in a Responses-style definition list; nothing is written here that the definitions do not already say. */
export function helpToolsFrom(definitions: readonly unknown[]): HelpTool[] {
  return definitions.flatMap((definition): HelpTool[] => {
    if (!isRecord(definition) || typeof definition["name"] !== "string") return [];
    const parameters = definition["parameters"];
    const properties =
      isRecord(parameters) && isRecord(parameters["properties"]) ? parameters["properties"] : {};
    const topics = Object.entries(properties).flatMap(([name, schema]) => {
      if (name === "intent" || !isRecord(schema)) return [];
      const type = Array.isArray(schema["type"])
        ? schema["type"].filter((part) => part !== "null").join(" or ")
        : typeof schema["type"] === "string"
          ? schema["type"]
          : "";
      const values = Array.isArray(schema["enum"]) ? `one of ${schema["enum"].join(", ")}` : type;
      const description =
        typeof schema["description"] === "string" ? `\n${schema["description"]}` : "";
      return [{ name, text: `${String(definition["name"])} ${name}: ${values}${description}` }];
    });
    const description =
      typeof definition["description"] === "string" ? definition["description"] : "";
    return [{ name: definition["name"], description, topics }];
  });
}

/** What `@help` can show besides the kinds: tool help, and the bundled address reference. */
export interface HelpSources {
  /** The tools this run can use: the core ones and those of the packages enabled for its profile. */
  readonly tools?: (run: AddressRun) => readonly HelpTool[];
  /** The full kind reference text; absent where no documentation ships. */
  readonly reference?: () => Promise<string | undefined>;
}

/** The kinds this run can use, one line each, with the grammar; `kinds` is the router's view of the run. */
export function helpKind(
  kinds: (run: AddressRun) => readonly {
    readonly kind: string;
    readonly summary: string;
    readonly writable: boolean;
  }[],
  sources: HelpSources = {},
): AddressKindSpec {
  const tools = (run: AddressRun) => sources.tools?.(run) ?? [];
  return {
    kind: "help",
    summary: META_KINDS.help,
    backing: "generated",
    selector: "lines",
    async list(run) {
      return [
        { path: "addresses", detail: "the full reference of every kind" },
        ...tools(run).map((tool) => ({ path: tool.name, detail: "the tool and its parameters" })),
      ];
    },
    async read(run, address) {
      const [name, ...rest] = address.path.flatMap((part) => part.split("/"));
      const rows = kinds(run).map(
        ({ kind, summary, writable }) => `@${kind}  ${summary}${writable ? " (writable)" : ""}`,
      );
      if (name === undefined)
        return lineRange(
          [
            ...GRAMMAR,
            "",
            ...rows,
            "",
            "@help/addresses is the full reference; @help/<tool> and @help/<tool>/<topic> explain a tool.",
          ].join("\n"),
          address.range,
        );
      if (name === "addresses") {
        if (rest.length > 0) throw new AddressError("@help/addresses takes no topic");
        const reference = await sources.reference?.();
        return clipText(
          lineRange(
            [...GRAMMAR, "", ...rows, ...(reference === undefined ? [] : ["", reference])].join(
              "\n",
            ),
            address.range,
          ),
          MAX_TEXT_BYTES,
        );
      }
      const tool = tools(run).find((candidate) => candidate.name === name);
      if (tool === undefined)
        throw new AddressError(
          `@help/${name}: no such tool; @help/addresses is the kind reference`,
        );
      const [topic, ...more] = rest;
      if (topic === undefined)
        return lineRange(
          [
            `${tool.name}: ${tool.description}`,
            ...(tool.topics.length === 0
              ? []
              : ["topics:", ...tool.topics.map((entry) => `  @help/${tool.name}/${entry.name}`)]),
          ].join("\n"),
          address.range,
        );
      const found =
        more.length === 0 ? tool.topics.find((entry) => entry.name === topic) : undefined;
      if (found === undefined)
        throw new AddressError(
          `@help/${tool.name}/${rest.join("/")}: no such topic; @help/${tool.name} lists them`,
        );
      return lineRange(found.text, address.range);
    },
  };
}
