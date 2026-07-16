/**
 * jardopi-view — render markdown inline in the chat (T-054).
 *
 * One `md` tool (L2): the agent passes a markdown file path or raw markdown
 * content, and the result spawns inline as a themed component via the tool's
 * own `renderResult` — headings, bold/italic, inline + fenced code, lists,
 * blockquotes, tables, links. All colors come from `ctx.theme` tokens (T-034
 * maple), never hardcoded. Plain-text fallback everywhere: no-UI modes see
 * the raw markdown as the tool-result text, and the renderer degrades to
 * hard-wrapped plain text on parse failure or missing details. Big files are
 * length-capped: collapsed results preview the first lines (press the
 * app.tools.expand key for the rest, hard cap beyond that) and oversized
 * input is truncated. `/md <file.md>` does the same for humans via a
 * display-only custom entry + entry renderer, so a rendered file never enters
 * the model's context on later turns (T-145). The markdown engine lives in jardopi-core
 * (`core/markdown.ts`) so other extensions can reuse it (L1-safe: extensions
 * import only core). The extension folder stays `jardopi-view` (catalog
 * identity) even though the user-facing surface is `md`.
 */
import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme, keyText } from "@earendil-works/pi-coding-agent";
import type { SelectItem, SelectListLayoutOptions, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  boardWithSeparator,
  clampLines,
  plainFallback,
  renderMarkdown,
  type MdStyle,
} from "../../core/index.ts";

/** Custom-entry type used by /md (rendered by the entry renderer below). */
export const ENTRY_TYPE = "jardopi.view.md";
/** Keybinding that toggles collapsed tool/message output (default ctrl+o). */
export const EXPAND_KEYBINDING = "app.tools.expand";
/** Collapsed tool-result preview length; expand to see the rest. */
export const PREVIEW_LINES = 20;
/** Hard cap even when expanded — keeps megafiles from flooding the TUI. */
export const EXPANDED_MAX_LINES = 2000;
/** Input cap: markdown beyond this many characters is truncated. */
export const MAX_MARKDOWN_CHARS = 65_536;

/** Extensions the bare `/md` picker enumerates. */
const MD_EXTENSIONS = new Set([".md", ".markdown"]);
/** Directories the walk never descends into (mirrors jardopi-codegraph's readRepoFiles). */
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".pi",
  ".next",
  "vendor",
]);
/** Picker list cap — this is a menu, not an index, so a modest number suffices. */
const MAX_MD_FILES = 500;
const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 10,
  maxPrimaryColumnWidth: 24,
};

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot);
}

/**
 * Stack-based recursive walk from `root`, returning repo-relative `.md`/
 * `.markdown` paths (posix-joined), sorted for a stable picker order. Skips
 * `IGNORED_DIRS` and dotdirs; capped at `MAX_MD_FILES`; never throws (an
 * unreadable directory is skipped, not fatal). Local to jardopi-view — not
 * imported from jardopi-codegraph (L1: no cross-extension imports).
 */
export function findMarkdownFiles(root: string): string[] {
  const files: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0 && files.length < MAX_MD_FILES) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith(".")) stack.push(full);
        continue;
      }
      if (!entry.isFile() || !MD_EXTENSIONS.has(extensionOf(entry.name))) continue;
      files.push(relative(root, full).split(sep).join("/"));
      if (files.length >= MAX_MD_FILES) break;
    }
  }
  return files.toSorted();
}

/** Picker rows for the bare `/md` command — one item per markdown path found. */
export function buildMdMenu(paths: readonly string[]): SelectItem[] {
  return paths.map((path) => ({ value: path, label: path }));
}

/**
 * Wire a `SelectList` overlay: `onSelect` resolves with the chosen relative
 * path, `onCancel` (Esc) resolves undefined — mirrors `createEffortPicker`
 * (jardopi-effort/index.ts).
 */
export function createMdPicker(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (value: string | undefined) => void,
): SelectList {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

export interface ViewDetails {
  markdown: string;
  /** Absolute path when the markdown came from a file. */
  source?: string;
  /** True when the input was cut at MAX_MARKDOWN_CHARS. */
  truncated?: boolean;
}

const parameters = Type.Object({
  file: Type.Optional(
    Type.String({ description: "Path to a markdown file (absolute, or relative to cwd)" }),
  ),
  content: Type.Optional(
    Type.String({ description: "Raw markdown to render (alternative to file)" }),
  ),
});

/** Cap oversized markdown input. */
export function capMarkdown(markdown: string): { markdown: string; truncated: boolean } {
  if (markdown.length <= MAX_MARKDOWN_CHARS) return { markdown, truncated: false };
  return { markdown: markdown.slice(0, MAX_MARKDOWN_CHARS), truncated: true };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isViewDetails(value: unknown): value is ViewDetails {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)["markdown"] === "string"
  );
}

/**
 * Themed lines for a view (pure; unit-tested): rendered markdown, capped to
 * a preview when collapsed and to a hard maximum when expanded, with dim
 * truncation hints. `expandKey` is the resolved label for the expand
 * keybinding (e.g. "ctrl+o"); when it is empty the collapsed hint degrades to
 * a generic wording rather than naming a missing key.
 */
export function buildViewLines(
  details: ViewDetails,
  style: MdStyle,
  width: number,
  expanded: boolean,
  expandKey: string,
): string[] {
  const maxLines = expanded ? EXPANDED_MAX_LINES : PREVIEW_LINES;
  const rendered = renderMarkdown(details.markdown, style, { width, maxLines });
  const lines = [...rendered.lines];
  if (rendered.truncated) {
    const hidden = rendered.total - rendered.lines.length;
    const collapsedHint = expandKey === "" ? "expand to view" : `press ${expandKey} to expand`;
    lines.push(
      style.fg(
        "dim",
        expanded
          ? `… ${hidden} more lines (render cap)`
          : `… +${hidden} more lines — ${collapsedHint}`,
      ),
    );
  }
  if (details.truncated === true) {
    lines.push(style.fg("dim", `… input truncated at ${MAX_MARKDOWN_CHARS} characters`));
  }
  return lines;
}

/** Minimal pi-tui Component shape (structural — no runtime pi-tui import, L7). */
export interface ViewComponent {
  render(width: number): string[];
  invalidate(): void;
}

/** Wrap a line builder in a width-cached Component. */
export function viewComponent(build: (width: number) => string[]): ViewComponent {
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

/**
 * Local result shape: `AgentToolResult<ViewDetails | undefined>` plus the
 * `isError` flag Pi's runner honors on extension tool results (same idiom as
 * the other jardopi tools).
 */
interface ViewToolResult {
  content: { type: "text"; text: string }[];
  details: ViewDetails | undefined;
  isError?: boolean;
}

function toolError(text: string): ViewToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

/** Joined text blocks of a tool-result content array (defensive: unknown-in). */
function textOf(content: readonly unknown[]): string {
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") {
      parts.push(record["text"]);
    }
  }
  return parts.join("\n");
}

/** Read + cap a markdown file; returns an error string instead of throwing. */
function loadFile(cwd: string, file: string): { details: ViewDetails } | { error: string } {
  const path = resolve(cwd, file);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return { error: `md: cannot read ${path}: ${errorMessage(error)}` };
  }
  const capped = capMarkdown(raw);
  return {
    details: {
      markdown: capped.markdown,
      source: path,
      ...(capped.truncated ? { truncated: true } : {}),
    },
  };
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool<typeof parameters, ViewDetails | undefined>({
    name: "md",
    label: "Markdown",
    description:
      "Render markdown inline in the chat as a formatted, themed view (headings, emphasis, " +
      "code, lists, quotes, tables, links). Pass file (a markdown file path) or content (raw " +
      "markdown) — exactly one. Use it to present docs, READMEs, or notes to the user as " +
      "rendered markdown instead of raw '##' syntax; use read when you need line numbers for " +
      "editing.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ViewToolResult> {
      const file = params.file?.trim() ?? "";
      const content = params.content ?? "";
      if (file === "" && content === "") {
        return toolError("md: provide file (a markdown path) or content (raw markdown)");
      }
      if (file !== "" && content !== "") {
        return toolError("md: provide either file or content, not both");
      }
      let details: ViewDetails;
      if (file !== "") {
        const loaded = loadFile(ctx.cwd, file);
        if ("error" in loaded) return toolError(loaded.error);
        details = loaded.details;
      } else {
        const capped = capMarkdown(content);
        details = { markdown: capped.markdown, ...(capped.truncated ? { truncated: true } : {}) };
      }
      // Plain markdown as the result text = the no-UI / non-TUI fallback.
      const text =
        details.truncated === true
          ? `${details.markdown}\n… [truncated at ${MAX_MARKDOWN_CHARS} characters]`
          : details.markdown;
      return { content: [{ type: "text", text }], details };
    },
    renderResult(result, options, theme, context) {
      if (context.isError || !isViewDetails(result.details)) {
        // Graceful fallback: plain hard-wrapped text, themed as error/output.
        const text = textOf(result.content);
        const color = context.isError ? "error" : "toolOutput";
        return viewComponent((width) =>
          plainFallback(text, width).map((line) => theme.fg(color, line)),
        );
      }
      const details = result.details;
      const expandKey = keyText(EXPAND_KEYBINDING);
      return viewComponent((width) =>
        buildViewLines(details, theme, width, options.expanded, expandKey),
      );
    },
  });

  // Human-facing /md — same loader + renderer, delivered as a display-only
  // custom entry. Unlike a custom message (sendMessage), a custom entry is
  // ignored by buildSessionContext, so the rendered file never enters the
  // model's context on later turns (T-145) and never triggers a turn.
  pi.registerEntryRenderer<ViewDetails>(ENTRY_TYPE, (entry, options, theme: Theme) => {
    const details = isViewDetails(entry.data) ? entry.data : { markdown: "" };
    const expandKey = keyText(EXPAND_KEYBINDING);
    return viewComponent((width) =>
      buildViewLines(details, theme, width, options.expanded, expandKey),
    );
  });

  /** Load `target`, then append the display-only entry the renderer paints. */
  function renderFile(target: string, ctx: ExtensionCommandContext): void {
    const loaded = loadFile(ctx.cwd, target);
    if ("error" in loaded) {
      ctx.ui.notify(loaded.error, "error");
      return;
    }
    if (!ctx.hasUI) {
      // Custom entries only paint under the interactive entry renderer; with no
      // TUI there is nothing to render them, and sendMessage is off-limits — it
      // would leak the whole file into the model context on every later turn
      // (T-145). Tell the user instead of appending an entry no one will see.
      ctx.ui.notify(
        `md: no interactive UI to render ${loaded.details.source ?? target}`,
        "warning",
      );
      return;
    }
    pi.appendEntry(ENTRY_TYPE, loaded.details);
  }

  pi.registerCommand("md", {
    description:
      "Render a markdown file inline as formatted markdown: /md <file.md>, or /md with no " +
      "argument to pick one",
    handler: async (args, ctx): Promise<void> => {
      const target = args.trim();
      if (target !== "") {
        renderFile(target, ctx);
        return;
      }

      if (!ctx.hasUI) {
        ctx.ui.notify("usage: /md <file.md> — no interactive UI to pick", "warning");
        return;
      }

      const paths = findMarkdownFiles(ctx.cwd);
      if (paths.length === 0) {
        ctx.ui.notify("md: no markdown files found in project", "info");
        return;
      }

      // T-089: `overlay:false` renders in place of the editor, matching
      // /effort, /profile, /skills, /agents. See docs/extensions-map.md
      // "Picker UI convention".
      const chosen = await ctx.ui.custom<string | undefined>(
        (_tui, _theme, _keybindings, done) =>
          boardWithSeparator(createMdPicker(buildMdMenu(paths), getSelectListTheme(), done)),
        { overlay: false },
      );
      if (chosen === undefined) return;
      renderFile(chosen, ctx);
    },
  });
}
