/**
 * jardopi-tools — compact, maple-themed rendering for Pi's built-in tools.
 *
 * Overrides read / grep / find / ls / write / edit / bash by re-registering each
 * built-in via `createXToolDefinition(cwd)` with `renderShell:"self"` + a compact
 * `renderResult`. Execute, schema, and prompt metadata are inherited untouched —
 * the model sees identical tools, so this costs ZERO added tokens; only the TUI
 * block changes. This is Pi's officially supported "Overriding Built-in Tools"
 * path (extensions.md §"Overriding Built-in Tools"); a benign one-time warning
 * per override shows in interactive mode. Remove the extension (or run
 * `pi --no-builtin-tools`) to restore native rendering.
 *
 * Hybrid layout — one line per call:
 *
 *     ┊   read   core/index.ts → 42 lines
 *     ┊   bash   npm test → exit 1
 *     ┊        AssertionError: expected '…' to contain 'tok/s'
 *
 * While a call runs, one dim in-flight line (`renderCall`) shows in the same
 * shape; once the result settles it renders empty and the card takes over, so
 * nothing duplicates. Collapsed budget: one line on success, two on failure —
 * never the payload. A failure adds a dim-red detail line; `ctrl+o`
 * (options.expanded) appends the
 * full diff / output. Colours are maple theme tokens via `theme.fg`, so the cards
 * track whatever theme is active. Glyphs are Nerd Font (nf-fa), the same set the
 * statusline uses. Every line is width-clamped (core `clampLines`) so a card can
 * never overflow and crash the TUI.
 */
import type { TSchema } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  Theme,
  ThemeColor,
  ToolDefinition,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { homedir } from "node:os";
import { clampLines } from "../../core/index.ts";

// ── palette + glyphs ─────────────────────────────────────────────────────────

const GUTTER = "┊";

type Family = "read" | "edit" | "bash";

/** Tool → visual family (colour group). */
const FAMILY: Record<string, Family> = {
  read: "read",
  grep: "read",
  find: "read",
  ls: "read",
  write: "edit",
  edit: "edit",
  bash: "bash",
};

/** Family → maple theme token that yields its hue (cyan / peach / purple). */
const FAMILY_COLOR: Record<Family, ThemeColor> = {
  read: "mdQuote", // maple cyan
  edit: "syntaxType", // maple peach
  bash: "syntaxKeyword", // maple purple
};

/** Nerd Font (nf-fa) glyph per tool — same font range the statusline uses. */
const ICON: Record<string, string> = {
  read: "", // nf-fa-file-text-o
  grep: "", // nf-fa-search
  find: "", // nf-fa-search
  ls: "", // nf-fa-folder
  write: "", // nf-fa-pencil
  edit: "", // nf-fa-pencil
  bash: "", // nf-fa-terminal
};

/** Longest built-in name, for target alignment. */
const NAME_WIDTH = 5;

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

/** The render-context fields the compact renderer reads (structural — the full
 * ToolRenderContext is not root-exported). */
type RenderCtx = { args: unknown; isError: boolean; isPartial: boolean };

// ── pure helpers (exported for tests) ────────────────────────────────────────

/** First text block of a tool result, or "". */
export function resultText(result: AgentToolResult<unknown>): string {
  for (const block of result.content) {
    if (block.type === "text") return block.text;
  }
  return "";
}

const HOME = homedir();

/** Collapse `$HOME` → `~`; leave everything else. */
function shortPath(path: string): string {
  if (path === HOME) return "~";
  return path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path;
}

/** Read one string field off unknown tool args. */
function strField(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  // Safe narrowing after the object guard; not `any`.
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The concrete target shown after the tool name (path / command / pattern). */
export function describeTarget(name: string, args: unknown): string {
  if (name === "bash") return (strField(args, "command") ?? "").replace(/\s+/g, " ").trim();
  if (name === "grep" || name === "find") {
    const pattern = strField(args, "pattern") ?? "";
    const path = strField(args, "path");
    return path !== undefined && path !== "" ? `${pattern} · ${shortPath(path)}` : pattern;
  }
  const path = strField(args, "path");
  return path !== undefined ? shortPath(path) : "";
}

/** Count added / removed lines in an edit diff. */
function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** Grep result → { matches, files } parsed from `path:line:` output. */
function grepCounts(text: string): { matches: number; files: number } {
  if (text.trim().startsWith("No matches")) return { matches: 0, files: 0 };
  const files = new Set<string>();
  let matches = 0;
  for (const line of text.split("\n")) {
    const hit = /^(.+?):\d+:/.exec(line);
    if (hit?.[1] !== undefined) {
      matches++;
      files.add(hit[1]);
    }
  }
  return { matches, files: files.size };
}

function nonEmptyLines(text: string): number {
  return text.trim() === ""
    ? 0
    : text
        .trim()
        .split("\n")
        .filter((l) => l.trim() !== "").length;
}

/** Coloured result summary: `→ <summary>` with a semantic colour. */
export function summarize(
  name: string,
  text: string,
  diff: string | undefined,
  isError: boolean,
  fg: Fg,
): string {
  if (isError) {
    if (name === "bash") {
      const code = /exit code:\s*(\d+)/.exec(text)?.[1];
      return fg("error", code !== undefined ? `exit ${code}` : "failed");
    }
    return fg("error", text.split("\n")[0]?.trim() || "error");
  }
  switch (name) {
    case "read": {
      const n = text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
      return fg("success", `${n} lines`);
    }
    case "write": {
      const bytes = /wrote (\d+) bytes/i.exec(text)?.[1];
      return fg("success", bytes !== undefined ? `${bytes} b` : "written");
    }
    case "edit": {
      if (diff === undefined || diff.trim() === "") return fg("success", "applied");
      const { added, removed } = diffCounts(diff);
      return `${fg("success", `+${added}`)} ${fg("error", `−${removed}`)}`;
    }
    case "bash":
      return fg("success", "done");
    case "grep": {
      const { matches, files } = grepCounts(text);
      return fg(
        "success",
        `${matches} ${matches === 1 ? "match" : "matches"} · ${files} ${files === 1 ? "file" : "files"}`,
      );
    }
    case "find": {
      const n = nonEmptyLines(text);
      return fg("success", `${n} ${n === 1 ? "file" : "files"}`);
    }
    case "ls": {
      const n = nonEmptyLines(text);
      return fg("success", `${n} ${n === 1 ? "entry" : "entries"}`);
    }
    default:
      return fg("success", "done");
  }
}

/** Expanded (`ctrl+o`) continuation lines for a settled result. */
function expandedLines(
  name: string,
  text: string,
  diff: string | undefined,
  target: string,
  fg: Fg,
): string[] {
  const indent = `${fg("dim", GUTTER)}    `;
  if (name === "bash") {
    const out = [`${indent}${fg("dim", `$ ${target}`)}`];
    for (const line of text.replace(/\s+$/, "").split("\n"))
      out.push(`${indent}${fg("toolOutput", line)}`);
    return out;
  }
  if ((name === "edit" || name === "write") && diff !== undefined && diff.trim() !== "") {
    return diff
      .replace(/\s+$/, "")
      .split("\n")
      .map((line) => {
        if (line.startsWith("+") && !line.startsWith("+++"))
          return `${indent}${fg("toolDiffAdded", line)}`;
        if (line.startsWith("-") && !line.startsWith("---"))
          return `${indent}${fg("toolDiffRemoved", line)}`;
        return `${indent}${fg("toolDiffContext", line)}`;
      });
  }
  return text
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => `${indent}${fg("toolOutput", line)}`);
}

export interface CardInput {
  text: string;
  diff: string | undefined;
  target: string;
  isError: boolean;
  expanded: boolean;
}

/** The hybrid compact block for one settled tool call. */
export function renderCard(name: string, input: CardInput, fg: Fg): string[] {
  const family = FAMILY[name] ?? "read";
  const glyph = ICON[name] ?? "";
  const mark = input.isError ? fg("error", "") : fg("success", "");
  const label = fg(FAMILY_COLOR[family], `${glyph} ${name.padEnd(NAME_WIDTH)}`);
  const target = input.target === "" ? "" : `${fg("dim", input.target)} `;
  const summary = summarize(name, input.text, input.diff, input.isError, fg);
  const lines = [`${fg("dim", GUTTER)} ${mark} ${label} ${target}${fg("dim", "→")} ${summary}`];
  if (input.isError) {
    const detail = input.text.split("\n").find((l) => l.trim() !== "");
    if (detail !== undefined)
      lines.push(`${fg("dim", GUTTER)}       ${fg("error", detail.trim())}`);
  }
  if (input.expanded) lines.push(...expandedLines(name, input.text, input.diff, input.target, fg));
  return lines;
}

/** In-flight mark — nf-fa-circle-o, the same glyph the subagents widget uses. */
const RUNNING = "";

/** The single dim in-flight line shown while a call has no settled result. */
export function renderCallLine(name: string, target: string, fg: Fg): string {
  const family = FAMILY[name] ?? "read";
  const glyph = ICON[name] ?? "";
  const label = fg(FAMILY_COLOR[family], `${glyph} ${name.padEnd(NAME_WIDTH)}`);
  const targetPart = target === "" ? "" : `${fg("dim", target)} `;
  return `${fg("dim", GUTTER)} ${fg("dim", RUNNING)} ${label} ${targetPart}${fg("dim", "→ …")}`;
}

// ── component + registration ─────────────────────────────────────────────────

/** Wrap a width→lines builder in a width-clamped, cached component. */
function linesComponent(build: (width: number) => string[]): Component {
  let cache: { width: number; lines: string[] } | undefined;
  return {
    render(width: number): string[] {
      if (cache === undefined || cache.width !== width) {
        cache = { width, lines: clampLines(build(width), width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
}

/** Pull the display diff off an edit/write result, if present. */
function resultDiff(result: AgentToolResult<unknown>): string | undefined {
  const details = result.details;
  if (typeof details !== "object" || details === null) return undefined;
  const diff = (details as Record<string, unknown>)["diff"];
  return typeof diff === "string" ? diff : undefined;
}

/**
 * Built-ins that another jardopi extension already overrides — Pi refuses two
 * registrations of the same name, so jardopi-tools must not touch these.
 * jardopi-hashline owns `edit`.
 *
 * Static on purpose: `getAllTools()` would detect this dynamically, but it is an
 * action method that throws ("Extension runtime not initialized") if called
 * during extension loading — which is exactly when registration runs.
 */
export const SKIP: ReadonlySet<string> = new Set(["edit"]);

/** Re-register one built-in with the compact renderer, inheriting everything else. */
function override<P extends TSchema, D>(pi: ExtensionAPI, def: ToolDefinition<P, D>): void {
  const name = def.name;
  if (SKIP.has(name)) return; // another extension already owns this built-in
  pi.registerTool<P, D>({
    ...def,
    renderShell: "self",
    // In-flight: one dim line. Settled: empty — the result card owns the row.
    // `args: unknown`: the def's typebox `Static` and pi-ai's nested-typebox
    // `StaticType` are distinct generic identities — structural `unknown` is the
    // same dodge RenderCtx uses (describeTarget narrows internally).
    renderCall: (args: unknown, theme: Theme, context: RenderCtx): Component => {
      const fg: Fg = (color, text) => theme.fg(color, text);
      if (!context.isPartial) return linesComponent(() => []);
      return linesComponent(() => [renderCallLine(name, describeTarget(name, args), fg)]);
    },
    renderResult: (
      result: AgentToolResult<D>,
      options: ToolRenderResultOptions,
      theme: Theme,
      context: RenderCtx,
    ): Component => {
      // Streaming/partial results stay collapsed behind the in-flight line.
      if (options.isPartial) return linesComponent(() => []);
      const fg: Fg = (color, text) => theme.fg(color, text);
      const input: CardInput = {
        text: resultText(result),
        diff: resultDiff(result),
        target: describeTarget(name, context.args),
        isError: context.isError,
        expanded: options.expanded,
      };
      return linesComponent(() => renderCard(name, input, fg));
    },
  });
}

export default function jardopiTools(pi: ExtensionAPI): void {
  const cwd = process.cwd();
  override(pi, createReadToolDefinition(cwd));
  override(pi, createGrepToolDefinition(cwd));
  override(pi, createFindToolDefinition(cwd));
  override(pi, createLsToolDefinition(cwd));
  override(pi, createWriteToolDefinition(cwd));
  override(pi, createEditToolDefinition(cwd));
  override(pi, createBashToolDefinition(cwd));
}
