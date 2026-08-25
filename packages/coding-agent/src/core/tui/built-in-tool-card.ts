import { homedir } from "node:os";
import type { TSchema } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { describeReadToolCardTarget } from "../tools/read.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../tools/truncate.ts";
import type { ActivityDeclaration } from "./activity.ts";
import {
  genericToolCard,
  type ToolCardResultView,
  type ToolCardSpec,
  toolCardRenderers,
} from "./tool-card.ts";
import type { BoundTheme } from "./span.ts";

const FAMILY = {
  read: { icon: "", color: "mdQuote" },
  grep: { icon: "", color: "mdQuote" },
  find: { icon: "", color: "mdQuote" },
  ls: { icon: "", color: "mdQuote" },
  write: { icon: "", color: "syntaxType" },
  bash: { icon: "", color: "syntaxKeyword" },
} as const;

/** FAMILY is the roster: a built-in earns a card by having a chrome entry there,
 *  so the type, the activity table and the predicate all follow from it. */
type CardedBuiltIn = keyof typeof FAMILY;

const ACTIVITY: Record<CardedBuiltIn, ActivityDeclaration> = {
  read: { verb: "reading" },
  grep: { verb: "searching" },
  find: { verb: "finding" },
  ls: { verb: "listing" },
  write: { verb: "writing" },
  bash: { verb: "running" },
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(value: unknown, key: string): string | undefined {
  const field = record(value)?.[key];
  return typeof field === "string" ? field : undefined;
}

function shortPath(path: string): string {
  const home = homedir();
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function describeTarget(name: CardedBuiltIn, args: unknown, cwd: string): string {
  if (name === "read") return describeReadToolCardTarget(args, cwd);
  if (name === "bash") return (stringField(args, "command") ?? "").replace(/\s+/gu, " ").trim();
  if (name === "grep" || name === "find") {
    const pattern = stringField(args, "pattern") ?? "";
    const path = stringField(args, "path");
    return path === undefined || path === "" ? pattern : `${pattern} · ${shortPath(path)}`;
  }
  return shortPath(stringField(args, "path") ?? "");
}

function nonEmptyLineCount(text: string): number {
  let count = 0;
  let start = 0;
  while (start <= text.length) {
    const separator = text.indexOf("\n", start);
    const end = separator < 0 ? text.length : separator;
    if (text.slice(start, end).trim() !== "") count += 1;
    if (separator < 0) break;
    start = separator + 1;
  }
  return count;
}

function lineCountIncludingEmpty(text: string): number {
  if (text === "") return 0;
  let count = 1;
  for (const character of text) if (character === "\n") count += 1;
  return count;
}

function counted(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function grepCounts(text: string): { readonly files: number; readonly matches: number } {
  if (text.trim().startsWith("No matches")) return { matches: 0, files: 0 };
  const condensed = /^(\d+) matches across (\d+) files?:/u.exec(text.trimStart());
  if (condensed?.[1] !== undefined && condensed[2] !== undefined) {
    return { matches: Number(condensed[1]), files: Number(condensed[2]) };
  }
  const files = new Set<string>();
  let matches = 0;
  let start = 0;
  while (start <= text.length) {
    const separator = text.indexOf("\n", start);
    const end = separator < 0 ? text.length : separator;
    const line = text.slice(start, end);
    const hit = /^(.+?):\d+:/u.exec(line);
    if (hit?.[1] !== undefined) {
      matches += 1;
      files.add(hit[1]);
    }
    if (separator < 0) break;
    start = separator + 1;
  }
  return { matches, files: files.size };
}

function listedCount(name: "find" | "ls", view: ToolCardResultView): number {
  const text = view.text.trim();
  if (name === "find" && text.startsWith("No files found")) return 0;
  if (name === "ls" && text === "(empty directory)") return 0;
  const details = record(view.details);
  const truncation = record(details?.["truncation"]);
  const outputLines = truncation?.["outputLines"];
  if (truncation?.["truncated"] === true && typeof outputLines === "number") return outputLines;
  const limit = details?.[name === "find" ? "resultLimitReached" : "entryLimitReached"];
  return typeof limit === "number" ? limit : nonEmptyLineCount(view.text);
}

function readLineCount(view: ToolCardResultView): number {
  const details = record(view.details);
  const structuralSummary = record(details?.["structuralSummary"]);
  const totalLines = structuralSummary?.["totalLines"];
  if (typeof totalLines === "number") return totalLines;
  const truncation = record(details?.["truncation"]);
  const outputLines = truncation?.["outputLines"];
  if (typeof outputLines === "number") return outputLines;
  const content = view.text.replace(
    /\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]\s*$/u,
    "",
  );
  if (content === "") return 0;
  const withoutTrailingNewline = content.replace(/\n$/u, "");
  return withoutTrailingNewline === "" ? 1 : lineCountIncludingEmpty(withoutTrailingNewline);
}

function summarize(name: CardedBuiltIn, view: ToolCardResultView, theme: BoundTheme): string {
  if (view.isError) {
    if (name === "bash") {
      const code = /(?:exit code:|exited with code)\s*(\d+)/iu.exec(view.text)?.[1];
      return theme.fg("error", code === undefined ? "failed" : `exit ${code}`);
    }
    return theme.fg("error", "failed");
  }
  if (name === "read") {
    const lines = readLineCount(view);
    return theme.fg("success", `${lines} ${lines === 1 ? "line" : "lines"}`);
  }
  if (name === "write") {
    const bytes = /wrote\s+(\d+)\s+bytes/iu.exec(view.text)?.[1];
    return theme.fg("success", bytes === undefined ? "written" : `${bytes} b`);
  }
  if (name === "grep") {
    const count = grepCounts(view.text);
    return theme.fg(
      "success",
      `${counted(count.matches, "match", "matches")} · ${counted(count.files, "file")}`,
    );
  }
  if (name === "find") return theme.fg("success", counted(listedCount(name, view), "file"));
  if (name === "ls")
    return theme.fg("success", counted(listedCount(name, view), "entry", "entries"));
  return theme.fg("success", "done");
}

function bashReceipt(view: ToolCardResultView, theme: BoundTheme): string[] {
  const details = record(view.details);
  const truncation = record(details?.["truncation"]);
  const fullOutputPath = details?.["fullOutputPath"];
  const warnings: string[] = [];
  if (typeof fullOutputPath === "string" && fullOutputPath !== "")
    warnings.push(`Full output: ${fullOutputPath}`);
  if (truncation?.["truncated"] === true) {
    const outputLines = truncation["outputLines"];
    const totalLines = truncation["totalLines"];
    if (
      truncation["truncatedBy"] === "lines" &&
      typeof outputLines === "number" &&
      typeof totalLines === "number"
    ) {
      warnings.push(`Truncated: showing ${outputLines} of ${totalLines} lines`);
    } else if (typeof outputLines === "number") {
      const maxBytes = truncation["maxBytes"];
      warnings.push(
        `Truncated: ${counted(outputLines, "line")} shown (${formatSize(typeof maxBytes === "number" ? maxBytes : DEFAULT_MAX_BYTES)} limit)`,
      );
    }
  }
  return warnings.length === 0 ? [] : [theme.fg("warning", `[${warnings.join(". ")}]`)];
}

function bashExpansion(view: ToolCardResultView, _target: string, theme: BoundTheme): string[] {
  if (view.text.trim() === "") return [];
  return view.text
    .replace(/\s+$/u, "")
    .split("\n")
    .map((line) => theme.fg("toolOutput", line));
}

function builtInCardSpec(name: CardedBuiltIn, cwd: string): ToolCardSpec {
  const family = FAMILY[name];
  const spec = genericToolCard({
    icon: family.icon,
    color: family.color,
    nameWidth: 5,
    target: (args) => describeTarget(name, args, cwd),
    summarize: (view, theme) => summarize(name, view, theme),
  });
  if (name !== "bash") return spec;
  return {
    ...spec,
    collapse: (view, _target, _width, theme) => bashReceipt(view, theme),
    expand: (view, target, _width, theme) => bashExpansion(view, target, theme),
  };
}

function isCardedBuiltIn(name: string): name is CardedBuiltIn {
  return name in FAMILY;
}

/** Resolve the shared visual contract for the host-owned lifecycle card. */
export function builtInToolCardSpec(name: string, cwd: string): ToolCardSpec | undefined {
  return isCardedBuiltIn(name) ? builtInCardSpec(name, cwd) : undefined;
}

/** Add package-owned compact cards while retaining specialized streaming renderers. */
export function withBuiltInToolCard<TParams extends TSchema, TDetails, TState>(
  definition: ToolDefinition<TParams, TDetails, TState>,
  cwd: string,
): ToolDefinition<TParams, TDetails, TState> {
  if (!isCardedBuiltIn(definition.name)) return definition;
  const name = definition.name;
  const originalCall = definition.renderCall;
  const originalResult = definition.renderResult;
  const cardRenderers = toolCardRenderers(name, builtInCardSpec(name, cwd));
  const wrapped: ToolDefinition<TParams, TDetails, TState> = {
    ...definition,
    activity: definition.activity ?? {
      ...ACTIVITY[name],
      subject: (args) => describeTarget(name, args, cwd),
    },
    renderShell: "self",
    renderCall: (args, theme, context) =>
      originalCall !== undefined && (name === "read" || name === "write")
        ? originalCall(args, theme, context)
        : cardRenderers.renderCall(args, theme, context),
    renderResult: (result, options, theme, context) => {
      return originalResult === undefined
        ? cardRenderers.renderResult(result, options, theme, context)
        : originalResult(result, options, theme, context);
    },
  };
  return Object.assign(wrapped, { spec: cardRenderers.spec });
}
