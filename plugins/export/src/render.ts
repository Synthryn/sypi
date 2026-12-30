import { plural } from "@synthryn/sypi/sdk/host";
import { Redactor } from "@synthryn/sypi/sdk/redaction";
import { codeBlock, markdownToHtml } from "./markdown.ts";
import { escapeHtml } from "./highlight.ts";
import type { Item } from "./session.ts";
import { STYLE } from "./style.ts";

export type Format = "html" | "md";

export interface Meta {
  readonly title: string;
  readonly exportedAt: Date;
  readonly sessionId: string;
}

export interface Rendered {
  readonly content: string;
  /** The items as written, with secrets masked: what a preview must show. */
  readonly items: readonly Item[];
  /** How many strings the redaction changed. */
  readonly redactions: number;
}

const redactor = new Redactor();

function redactItems(items: readonly Item[]): { items: Item[]; redactions: number } {
  let redactions = 0;
  const counted = (value: string, masked: string): string => {
    if (masked !== value) redactions++;
    return masked;
  };
  // `text` first: it remembers what it finds, so the same secret is masked where it appears bare.
  const mask = (value: string): string => redactor.text("transcript", value);
  const clean = (value: string): string => counted(value, mask(value));
  const out = items.map((item): Item =>
    item.kind === "message"
      ? { ...item, text: clean(item.text) }
      : {
          ...item,
          target: clean(item.target),
          summary: clean(item.summary),
          // In a secret file (`.env*`...) every value is masked, however it looks.
          output: counted(item.output, redactor.forExport(mask(item.output), item.target)),
          diff: counted(item.diff, redactor.patch("transcript", item.target, mask(item.diff))),
        },
  );
  return { items: out, redactions };
}

/** Fenced with more backticks than any run inside `body`. */
function fenced(body: string, language = ""): string {
  const fence = "`".repeat(
    Math.max(3, ...Array.from(body.matchAll(/`+/gu), (run) => run[0].length + 1)),
  );
  return `${fence}${language}\n${body}\n${fence}`;
}

const toolTitle = (item: Extract<Item, { kind: "tool" }>): string =>
  [item.name, item.target, item.status === "completed" ? "" : item.status]
    .filter((part) => part !== "")
    .join(" · ");

function markdownTool(item: Extract<Item, { kind: "tool" }>): string {
  const blocks = [
    item.summary === "" ? "" : fenced(item.summary, "text"),
    item.diff === "" ? "" : fenced(item.diff, "diff"),
    item.output === "" || item.diff !== "" ? "" : fenced(item.output),
  ].filter((block) => block !== "");
  return `<details>\n<summary>${escapeHtml(toolTitle(item))}</summary>\n\n${blocks.join("\n\n")}\n\n</details>`;
}

function renderMarkdown(items: readonly Item[], meta: Meta): string {
  const body = items.map((item) =>
    item.kind === "tool"
      ? markdownTool(item)
      : `## ${item.role === "user" ? "You" : "Assistant"}\n\n${item.text}`,
  );
  return `# ${meta.title}\n\n_Exported ${meta.exportedAt.toISOString()} · session ${meta.sessionId}_\n\n${body.join("\n\n")}\n`;
}

function htmlTool(item: Extract<Item, { kind: "tool" }>): string {
  const parts = [
    item.summary === "" ? "" : codeBlock(item.summary, "text"),
    item.diff === "" ? "" : codeBlock(item.diff, "diff"),
    item.output === "" || item.diff !== "" ? "" : codeBlock(item.output, ""),
  ].join("");
  const state = item.status === "completed" ? "" : ` class="failed"`;
  return `<details class="tool"><summary${state}><span class="tool-name">${escapeHtml(item.name)}</span>${
    item.target === "" ? "" : `<span class="tool-target">${escapeHtml(item.target)}</span>`
  }${item.status === "completed" ? "" : `<span class="tool-status">${escapeHtml(item.status)}</span>`}</summary>${parts}</details>`;
}

function renderHtml(items: readonly Item[], meta: Meta): string {
  const body = items.map((item) =>
    item.kind === "tool"
      ? htmlTool(item)
      : `<section class="msg ${item.role}"><div class="who">${item.role === "user" ? "You" : "Assistant"}</div><div class="prose">${markdownToHtml(item.text)}</div></section>`,
  );
  const stamp = meta.exportedAt.toISOString();
  const when = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(meta.exportedAt);
  const count = plural(items.length, "entry", "entries");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(meta.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header><h1>${escapeHtml(meta.title)}</h1><p class="meta">Exported <time datetime="${stamp}">${when} UTC</time> · session ${escapeHtml(meta.sessionId.slice(0, 8))} · ${count}</p></header>
${body.join("\n")}
</main>
</body>
</html>
`;
}

export const render = (format: Format, items: readonly Item[], meta: Meta): Rendered => {
  const redacted = redactItems(items);
  const redactedMeta = { ...meta, title: redactor.text("transcript", meta.title) };
  return {
    content:
      format === "html"
        ? renderHtml(redacted.items, redactedMeta)
        : renderMarkdown(redacted.items, redactedMeta),
    items: redacted.items,
    redactions: redacted.redactions,
  };
};
