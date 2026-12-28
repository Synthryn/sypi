import type { PackedSubmission } from "../storage/session-pack.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

const escape = (text: string): string =>
  text.replace(/[&<>"]/gu, (character) => `&#${character.charCodeAt(0)};`);

const readable = (json: string | null): string =>
  json === null ? "" : readableValue(JSON.parse(json));

function readableValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    const text = value["text"] ?? value["content"];
    if (typeof text === "string") return text;
  }
  return JSON.stringify(value, null, 2);
}

/**
 * The conversation as one self-contained page. It takes the records a pack holds, which are
 * already masked, and runs no script and loads nothing.
 */
export function sessionHtml(title: string, submissions: readonly PackedSubmission[]): string {
  const rows = submissions.flatMap(({ records }) =>
    records.map((record) => {
      const card: unknown =
        record.kind === "tool-result" && record.opaqueJson !== null
          ? JSON.parse(record.opaqueJson)
          : undefined;
      const [who, body] =
        record.kind === "user-message"
          ? ["You", readable(record.contentJson)]
          : record.kind === "assistant-message"
            ? ["SyPi", readable(record.contentJson)]
            : isRecord(card)
              ? [`Tool ${readableValue(card["tool"])}`, readableValue(card["content"])]
              : ["Tool", readable(record.contentJson)];
      return body === "" ? "" : `<h2>${escape(who)}</h2>\n<pre>${escape(body)}</pre>\n`;
    }),
  );
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(title)}</title>
<style>body{font-family:system-ui;max-width:60rem;margin:auto;padding:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
<h1>${escape(title)}</h1>
${rows.join("")}`;
}
