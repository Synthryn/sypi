import type { ToolKind } from "../../config/domains/tools.ts";
import { parseMetaAddress } from "../../../../../packages/protocol/src/meta-address.ts";
import { isRecord } from "../../../../../packages/protocol/src/value-guards.ts";
import { splitHunks } from "../../../../../packages/runtime/src/service/approval-hunks.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { summarizeJson } from "../../text/summary.ts";
import { currentAddressKinds } from "../addresses/kinds.ts";
import { num } from "./json.ts";

/** The slot id suffix of a tool: lower case, anything a slot id does not allow becomes `-`. */
export function slug(name: string): string {
  const kind = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^[^a-z]+/u, "");
  return kind === "" ? "tool" : kind;
}

/** Tool slugs a built-in card draws; everything else is the generic card (or MCP by prefix). */
export const KIND_SLUGS: Readonly<Record<string, ToolKind>> = {
  read: "read",
  "read-file": "read",
  view: "read",
  grep: "search",
  find: "search",
  glob: "search",
  search: "search",
  "workspace-search": "search",
  edit: "edit",
  "multi-edit": "edit",
  "apply-patch": "edit",
  write: "write",
  "write-file": "write",
  bash: "bash",
  command: "bash",
  shell: "bash",
  fetch: "web",
  "web-fetch": "web",
  "web-search": "web",
  "browser-open": "web",
  "browser-read": "web",
  "browser-screenshot": "web",
  "browser-har": "web",
  "browser-close": "web",
  skill: "skill",
  "read-skill-resource": "skill",
  har: "har",
  plugin: "plugin",
  wait: "wait",
  ask: "ask",
};

export function kindOf(name: string): ToolKind {
  const id = slug(name);
  return KIND_SLUGS[id] ?? (/^mcp(-|$)/u.test(id) ? "mcp" : "other");
}

/**
 * How a call draws: a refused call is the refusal card that says who stopped it, whatever tool it
 * named or slot it was drawn in.
 */
export const cardKind = (
  call: { readonly name: string; readonly refused?: true },
  fixed?: ToolKind,
): ToolKind => (call.refused === true ? "plugin" : (fixed ?? kindOf(call.name)));

export type Args = Readonly<Record<string, unknown>>;

export interface Call {
  readonly name: string;
  /** The tool input as an object; empty when the runtime only sent a one-line title. */
  readonly args: Args;
  /** The one-line title without the leading tool name (`read src/app.ts` -> `src/app.ts`). */
  readonly text: string;
}

/** The runtime sends either the call's JSON arguments or a one-line title; accept both. */
export function parseCall(name: string, input: string): Call {
  const trimmed = input.trim();
  if (trimmed.startsWith("{")) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (isRecord(value)) {
        return { name, args: value, text: "" };
      }
    } catch {
      // Not JSON after all: a title that happens to start with a brace.
    }
  }
  const [first = "", ...rest] = trimmed.split(/\s+/u);
  const named = slug(first) === slug(name) || first.toLowerCase() === name.toLowerCase();
  return { name, args: {}, text: named ? rest.join(" ") : trimmed };
}

/** The first of `keys` that holds a non-empty string. */
export function str(args: Args, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

const pathArg = (args: Args): string => str(args, "path", "file", "filePath", "file_path");

/** The file a read, edit or write call is about; empty for any other call. */
export function filePathOf(kind: ToolKind, call: Call): string {
  return kind === "read" || kind === "edit" || kind === "write"
    ? pathArg(call.args) || call.text
    : "";
}

/** The lines a read call names, by start and end or by offset and limit; undefined when neither. */
export function readRange(args: Args): { first: number; last: number | undefined } | undefined {
  const first = num(args["startLine"]) ?? num(args["start"]) ?? num(args["line"]);
  const last = num(args["endLine"]) ?? num(args["end"]);
  if (first !== undefined) return { first, last };
  const offset = num(args["offset"]);
  const limit = num(args["limit"]);
  if (offset !== undefined && limit !== undefined)
    return { first: offset + 1, last: offset + limit };
  return undefined;
}

export function byteRange(args: Args): { from: number; to: number } | undefined {
  const range = args["range"];
  if (typeof range !== "object" || range === null) return undefined;
  const { offset, length } = range as Record<string, unknown>;
  const from = num(offset);
  const size = num(length);
  return from === undefined || size === undefined ? undefined : { from, to: from + size };
}

export function commandLine(call: Call): string {
  const direct = str(call.args, "command", "cmd");
  if (direct !== "") return direct;
  const executable = str(call.args, "executable");
  const argv = call.args["argv"];
  if (executable !== "") {
    const rest = Array.isArray(argv) ? argv.filter((a): a is string => typeof a === "string") : [];
    return [executable, ...rest].join(" ");
  }
  return call.text;
}

/** MCP tool names are `mcp__server__tool` (or `mcp-server-tool` once slugged). */
export function mcpParts(name: string): { server: string; tool: string } {
  const parts = name.split(/__+/u);
  if (parts.length >= 3 && parts[0]?.toLowerCase() === "mcp") {
    return { server: parts[1] ?? "", tool: parts.slice(2).join("__") };
  }
  const dotted = name.replace(/^mcp[-_.:/]+/iu, "");
  const at = dotted.search(/[.:/]/u);
  return at < 0
    ? { server: "", tool: dotted }
    : { server: dotted.slice(0, at), tool: dotted.slice(at + 1) };
}

const scalar = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

/** The first of `keys` (comma separated) the call carries as text or a number, else its first scalar argument. */
function argumentSummary(args: Args, keys: string): string {
  const wanted = keys.split(",").map((key) => key.trim());
  const named = wanted.map((key) => scalar(args[key])).find((value) => value !== "");
  return (
    named ??
    Object.values(args)
      .map(scalar)
      .find((value) => value !== "") ??
    ""
  );
}

/** One line for the collapsed header: what the call is about. */
export function summarize(kind: ToolKind, call: Call, summaryKeys = ""): string {
  const { args, text } = call;
  switch (kind) {
    case "read": {
      const path = pathArg(args) || text;
      const lines = readRange(args);
      if (lines !== undefined)
        return `${path}:${lines.first}${lines.last === undefined ? "" : `-${lines.last}`}`;
      const bytes = byteRange(args);
      return bytes === undefined ? path : `${path} [${bytes.from}-${bytes.to}]`;
    }
    case "search": {
      const pattern = str(args, "pattern", "query", "glob", "regex") || text;
      const where = str(args, "path", "directory", "dir");
      return where === "" ? pattern : `${pattern} in ${where}`;
    }
    case "edit":
    case "write":
      return pathArg(args) || text;
    case "bash":
      return commandLine(call);
    case "mcp": {
      const { server, tool } = mcpParts(call.name);
      return server === "" ? tool : `${server}/${tool}`;
    }
    case "web":
      return str(args, "url", "query") || text;
    case "skill":
      return str(args, "skill", "skillId", "name", "path") || text;
    case "har": {
      const filters = ["url", "method", "status", "mime"].flatMap((key) => {
        const value = str(args, key);
        return value === "" ? [] : [`${key}=${value}`];
      });
      const index = num(args["index"]);
      const target = index === undefined ? filters : [`#${index}`];
      return (
        [str(args, "op"), str(args, "source"), ...target].filter((part) => part !== "").join(" ") ||
        text
      );
    }
    case "plugin":
      return summarizeJson(text);
    case "wait":
      return "";
    case "ask":
      return str(args, "question") || text;
    case "other":
      return text !== "" ? text : argumentSummary(args, summaryKeys);
  }
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  ts: "ts",
  tsx: "tsx",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  json: "json",
  md: "markdown",
  py: "python",
  rs: "rust",
  go: "go",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  toml: "toml",
  yml: "yaml",
  yaml: "yaml",
  css: "css",
  html: "html",
  c: "c",
  h: "c",
  cpp: "cpp",
  java: "java",
  rb: "ruby",
  sql: "sql",
};

/** Language for a code block, from the file extension; empty draws plain text. */
export function languageOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : (EXTENSIONS[path.slice(dot + 1).toLowerCase()] ?? "");
}

/** Lines of a text without the trailing newline's empty last line. */
export function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** False for a meta address (`@reply`, `@out/x`): a write there changes no file of the workspace. */
export const isWorkspacePath = (path: string): boolean => {
  const parsed = parseMetaAddress(path, currentAddressKinds());
  return !parsed.ok || parsed.address.kind === "file";
};

/** Whether a call changes a file's text: an edit, or a write of whole content. */
export const changesFile = (name: string): boolean => {
  const kind = kindOf(name);
  return kind === "edit" || kind === "write";
};

/** What a write call put in the file, as the diff of a new file; empty for any other call. */
export function writtenDiff(call: Call): string {
  const content = kindOf(call.name) === "write" ? str(call.args, "content") : "";
  return linesOf(content)
    .map((line) => `+${line}`)
    .join("\n");
}

/** Edits kept worked out: a card draws again and again, and a rewritten file takes tens of ms. */
const REPLACED_KEPT = 64;
const replacedKept = new Map<string, readonly string[]>();

/**
 * One text replaced by another as diff lines. What both hold stays unmarked, so the counts are those
 * of the approval that was asked for it.
 */
function replaced(before: string, after: string): readonly string[] {
  const key = `${before}\0${after}`;
  const known = replacedKept.get(key);
  if (known !== undefined) return known;
  const old = linesOf(before);
  const hunks = splitHunks(old.join("\n"), linesOf(after).join("\n"))?.hunks ?? [];
  const lines: string[] = [];
  let at = 0;
  const keep = (end: number): void => {
    for (; at < end; at++) lines.push(` ${old[at] ?? ""}`);
  };
  for (const hunk of hunks) {
    keep(hunk.oldStart);
    for (const line of hunk.lines.slice(hunk.leading, hunk.lines.length - hunk.trailing))
      lines.push(`${line.kind}${line.text}`);
    at = hunk.oldEnd;
  }
  keep(old.length);
  if (replacedKept.size >= REPLACED_KEPT)
    replacedKept.delete(replacedKept.keys().next().value as string);
  replacedKept.set(key, lines);
  return lines;
}

/**
 * The change an edit call states in one of the runtime's edit formats, as diff lines: a unified diff
 * as it is, search/replace blocks as removed and added text, line-anchored edits as the lines they
 * replace (by anchor) and add. `undefined` for a whole-file replacement.
 */
export function formatDiff(payload: string): string | undefined {
  if (/^@@ -\d/mu.test(payload)) return payload;
  const blocks = [
    ...payload.matchAll(/<{7} SEARCH\n([\s\S]*?)\n={7}\n([\s\S]*?)\n?>{7} REPLACE/gu),
  ];
  if (blocks.length > 0)
    return blocks.flatMap(([, before = "", after = ""]) => replaced(before, after)).join("\n");
  const lines = payload.split("\n");
  if (!lines.some((line) => /^(replace|delete) \d+#[0-9a-f]+/u.test(line))) return undefined;
  return lines
    .filter((line) => line.trim() !== "")
    .map((line) => (line.startsWith("+") ? line : `-${line}`))
    .join("\n");
}

/** A unified-diff body for an edit: explicit diff, old/new pair, a diff-shaped output, or the new text. */
export function diffOf(call: Call, output: string): string {
  const { args } = call;
  const diff = str(args, "diff", "patch");
  if (diff !== "") return diff;
  const before = str(args, "oldText", "old_string", "oldString", "old");
  const after = str(args, "newText", "new_string", "newString", "new");
  if (before !== "" || after !== "") return replaced(before, after).join("\n");
  if (linesOf(output).some((line) => /^[+-]/u.test(line))) return output;
  const replacement = str(args, "replacement");
  const stated = replacement === "" ? undefined : formatDiff(replacement);
  if (stated !== undefined) return stated;
  return replacement === ""
    ? output
    : linesOf(replacement)
        .map((line) => `+${line}`)
        .join("\n");
}

/** Exit code a command reported at the end of its output, if any. */
export function exitCode(output: string): number | undefined {
  const match = /\bexit(?:ed)?(?: with)?(?: status| code)?[: ]+(-?\d+)\s*$/iu.exec(
    output.trimEnd(),
  );
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** Pretty JSON when the text is JSON, else the text unchanged. */
export function prettyJson(text: string): { text: string; json: boolean } {
  try {
    return { text: JSON.stringify(JSON.parse(text), null, 2), json: true };
  } catch {
    return { text, json: false };
  }
}

/**
 * Whether a card starts folded to its header line, per Tool cards "open" and the per-kind settings.
 * A failed or pictured call stays open (and a read with no kept output has nothing to open).
 */
export function startsFolded(
  config: SypiConfig,
  kind: ToolKind,
  { bare, pictured, failed }: { bare: boolean; pictured: boolean; failed: boolean },
): boolean {
  if (config.chat.toolsOpen !== "per-tool") return config.chat.toolsOpen === "collapsed";
  return (config.tools.collapsed[kind] || (kind === "read" && bare)) && !pictured && !failed;
}
