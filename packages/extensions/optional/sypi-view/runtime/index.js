import { readFileSync, realpathSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import {
  SearchablePicker,
  genericToolCard,
  legend,
  mountBoard,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";
import { Markdown } from "@synthryn/sypi-tui";
export const ENTRY_TYPE = "sypi.view.md";
export const MAX_MARKDOWN_CHARS = 65_536;
export const MAX_MARKDOWN_LINES = 2_000;
export const DEFAULT_MAX_FILES = 500;
const MAX_READ_BYTES = 256 * 1024;
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  "vendor",
]);
const MARKDOWN_PICKER_LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 64,
  regionIdPrefix: "md-file",
};
const MARKDOWN_PICKER_LEGEND = legend({
  bindings: [
    {
      kind: "text",
      capability: "type",
      keys: [["type", 0]],
      keyHint: "type",
      pointers: [],
      pointerHint: "",
      action: "filter",
    },
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\x1b[A", -1],
        ["\x1b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel", "hover"],
      pointerHint: "wheel",
      action: "move",
    },
    {
      kind: "activate",
      capability: "commit",
      keys: [["\r", 0]],
      keyHint: "enter",
      pointers: ["click"],
      pointerHint: "click",
      action: "open",
    },
    {
      kind: "cancel",
      capability: "dismiss",
      keys: [["\x1b", 0]],
      keyHint: "esc",
      pointers: ["outside"],
      pointerHint: "click outside",
      action: "close",
    },
  ],
});
const parameters = Type.Object({
  file: Type.Optional(Type.String({ description: "markdown path relative to current project" })),
  content: Type.Optional(Type.String({ description: "raw markdown content" })),
});
function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot);
}
export function maxFiles(ctx) {
  const raw = ctx.readScopedSettings("view")?.["maxMdFiles"];
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_MAX_FILES;
}
/** Find project markdown without entering ignored or hidden directories. */
export function findMarkdownFiles(root, maximum = DEFAULT_MAX_FILES) {
  const files = [];
  const stack = [root];
  while (stack.length > 0 && files.length < maximum) {
    const directory = stack.pop();
    if (directory === undefined) break;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !IGNORED_DIRECTORIES.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile() || !MARKDOWN_EXTENSIONS.has(extensionOf(entry.name))) continue;
      files.push(relative(root, full).split(sep).join("/"));
      if (files.length >= maximum) break;
    }
  }
  return files.toSorted();
}
export function capMarkdown(markdown) {
  const source =
    markdown.length > MAX_MARKDOWN_CHARS ? markdown.slice(0, MAX_MARKDOWN_CHARS) : markdown;
  const lines = source.split("\n");
  const capped =
    lines.length > MAX_MARKDOWN_LINES ? lines.slice(0, MAX_MARKDOWN_LINES).join("\n") : source;
  return { markdown: capped, truncated: capped.length !== markdown.length };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function loadFile(cwd, file) {
  const candidate = resolve(cwd, file);
  try {
    const root = realpathSync(cwd);
    const source = realpathSync(candidate);
    const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
    if (source !== root && !source.startsWith(rootPrefix)) {
      return { error: "md: file must stay inside the current project" };
    }
    const stat = statSync(source);
    if (!stat.isFile()) return { error: "md: path is not a file" };
    if (stat.size > MAX_READ_BYTES) return { error: "md: file exceeds the 256 KiB read limit" };
    const capped = capMarkdown(readFileSync(source, "utf8"));
    return {
      details: {
        markdown: capped.markdown,
        source,
        ...(capped.truncated ? { truncated: true } : {}),
      },
    };
  } catch (error) {
    return { error: `md: cannot read project file: ${errorMessage(error)}` };
  }
}
function toolError(text) {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}
function isViewDetails(value) {
  return typeof value === "object" && value !== null && typeof value["markdown"] === "string";
}
function markdownTheme(theme) {
  return {
    heading: (text) => theme.fg("mdHeading", text),
    link: (text) => theme.fg("mdLink", text),
    linkUrl: (text) => theme.fg("mdLinkUrl", text),
    code: (text) => theme.fg("mdCode", text),
    codeBlock: (text) => theme.fg("mdCodeBlock", text),
    codeBlockBorder: (text) => theme.fg("mdCodeBlockBorder", text),
    quote: (text) => theme.fg("mdQuote", text),
    quoteBorder: (text) => theme.fg("mdQuoteBorder", text),
    hr: (text) => theme.fg("mdHr", text),
    listBullet: (text) => theme.fg("mdListBullet", text),
    bold: (text) => theme.bold(text),
    italic: (text) => theme.italic(text),
    strikethrough: (text) => theme.strikethrough(text),
    underline: (text) => theme.underline(text),
  };
}
function argumentString(args, name) {
  if (typeof args !== "object" || args === null) return undefined;
  const value = args[name];
  return typeof value === "string" ? value : undefined;
}
function renderEntry(details, theme) {
  return new Markdown(
    details.truncated ? `${details.markdown}\n\n… input truncated` : details.markdown,
    0,
    0,
    markdownTheme(theme),
  );
}
function markdownPickerTheme(host) {
  return {
    selectedPrefix: (text) => host.fg("accent", text),
    selectedText: (text) => host.fg("accent", text),
    description: (text) => host.fg("muted", text),
    scrollInfo: (text) => host.fg("muted", text),
    noMatch: (text) => host.fg("muted", text),
    match: (text) => host.fg("accent", host.bold(text)),
    legend: (text) => host.fg("dim", text),
  };
}
async function chooseMarkdownFile(ctx, files) {
  const dialog = () => ctx.ui.select("md", [...files]);
  if (typeof ctx.ui.runBoard !== "function") return dialog();
  const items = files.map((file) => ({ value: file, label: file }));
  return mountBoard(
    ctx,
    (done, host) =>
      new SearchablePicker({
        items,
        theme: markdownPickerTheme(host),
        layout: MARKDOWN_PICKER_LAYOUT,
        maxVisibleRows: 12,
        legend: false,
        searchText: (item) => item.value,
        onSelect: ({ value }) => done(value),
        onCancel: () => done(undefined),
      }),
    {
      height: "centered",
      title: "md",
      legend: MARKDOWN_PICKER_LEGEND,
      cancelValue: () => undefined,
      dialog,
      headless: () => undefined,
    },
  );
}
export default function view(api) {
  api.registerTool({
    ...toolCardRenderers(
      "md",
      genericToolCard({ target: (args) => argumentString(args, "file")?.trim() ?? "" }),
    ),
    name: "md",
    label: "Markdown",
    description:
      "Render one markdown file or raw markdown. Provide exactly one of file or content.",
    parameters,
    async execute(_id, params, _signal, _update, ctx) {
      const file = params.file?.trim() ?? "";
      const content = params.content ?? "";
      if (file === "" && content === "") return toolError("md: provide file or content");
      if (file !== "" && content !== "")
        return toolError("md: provide either file or content, not both");
      const loaded = file === "" ? { details: capMarkdown(content) } : loadFile(ctx.cwd, file);
      if ("error" in loaded) return toolError(loaded.error);
      const details = {
        markdown: loaded.details.markdown,
        ...("source" in loaded.details && loaded.details.source !== undefined
          ? { source: loaded.details.source }
          : {}),
        ...(loaded.details.truncated ? { truncated: true } : {}),
      };
      const text = details.truncated ? `${details.markdown}\n… input truncated` : details.markdown;
      return { content: [{ type: "text", text }], details };
    },
  });
  api.registerEntryRenderer(ENTRY_TYPE, (entry, _options, theme) => {
    const details = isViewDetails(entry.data) ? entry.data : { markdown: "" };
    return renderEntry(details, theme);
  });
  function appendFile(file, ctx) {
    const loaded = loadFile(ctx.cwd, file);
    if ("error" in loaded) {
      ctx.ui.notify(loaded.error, "error");
      return;
    }
    if (!ctx.hasUI) {
      ctx.ui.notify(`md: no interactive UI to render ${file}`, "warning");
      return;
    }
    api.appendEntry(ENTRY_TYPE, loaded.details);
  }
  api.registerCommand("md", {
    description: "Render markdown inline: /md <file.md>, or choose a project file with /md",
    handler: async (args, ctx) => {
      const file = args.trim();
      if (file !== "") {
        appendFile(file, ctx);
        return;
      }
      if (!ctx.hasUI) {
        ctx.ui.notify("usage: /md <file.md> — no interactive UI to choose", "warning");
        return;
      }
      const files = findMarkdownFiles(ctx.cwd, maxFiles(ctx));
      if (files.length === 0) {
        ctx.ui.notify("md: no markdown files found in project", "info");
        return;
      }
      const selected = await chooseMarkdownFile(ctx, files);
      if (selected !== undefined) appendFile(selected, ctx);
    },
  });
}
