import { Redactor } from "../../../packages/runtime/src/redaction/redactor.ts";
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
  /** Messages, tool calls and diffs hidden by the redaction service (strings that changed). */
  readonly redactions: number;
}

const redactor = new Redactor();

/** The items with every secret masked by the runtime's redaction service, and how many strings changed. */
export function redactItems(items: readonly Item[]): { items: Item[]; redactions: number } {
  let redactions = 0;
  const clean = (value: string): string => {
    const masked = redactor.text("transcript", value);
    if (masked !== value) redactions++;
    return masked;
  };
  const out = items.map(
    (item): Item =>
      item.kind === "message"
        ? { ...item, text: clean(item.text) }
        : {
            ...item,
            target: clean(item.target),
            summary: clean(item.summary),
            output: clean(item.output),
            diff: clean(item.diff),
          },
  );
  return { items: out, redactions };
}

/** A backtick fence longer than any run of backticks in `body`. */
const fence = (body: string): string =>
  "`".repeat(Math.max(3, ...Array.from(body.matchAll(/`+/gu), (run) => run[0].length + 1)));

const toolTitle = (item: Extract<Item, { kind: "tool" }>): string =>
  [item.name, item.target, item.status === "completed" ? "" : item.status]
    .filter((part) => part !== "")
    .join(" · ");

function markdownTool(item: Extract<Item, { kind: "tool" }>): string {
  const blocks = [
    item.summary === ""
      ? ""
      : `${fence(item.summary)}text\n${item.summary}\n${fence(item.summary)}`,
    item.diff === "" ? "" : `${fence(item.diff)}diff\n${item.diff}\n${fence(item.diff)}`,
    item.output === "" || item.diff !== ""
      ? ""
      : `${fence(item.output)}\n${item.output}\n${fence(item.output)}`,
  ].filter((block) => block !== "");
  return `<details>\n<summary>${escapeHtml(toolTitle(item))}</summary>\n\n${blocks.join("\n\n")}\n\n</details>`;
}

export function renderMarkdown(items: readonly Item[], meta: Meta): string {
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

export function renderHtml(items: readonly Item[], meta: Meta): string {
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
  const count = `${items.length} ${items.length === 1 ? "entry" : "entries"}`;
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
    redactions: redacted.redactions,
  };
};
