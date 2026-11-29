import { createReadStream } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { Delimiter } from "./config.ts";
import { Refusal } from "./infer.ts";

/** One record is held whole; a record larger than this is a broken quote more than data. */
export const MAX_RECORD = 4 * 1024 * 1024;
const CHARS = { comma: ",", tab: "\t", semicolon: ";", pipe: "|" } as const;

/** The separator a file uses, from the first line outside quotes. */
export function detect(head: string): string {
  const counts = new Map<string, number>(Object.values(CHARS).map((c) => [c, 0]));
  let quoted = false;
  for (const ch of head) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  const best = [...counts].toSorted((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ",";
}

/**
 * The records of a delimited text file, streamed: quoted fields may hold separators, doubled quotes
 * and line breaks; `\r\n`, `\n` and `\r` end a record; a byte order mark is dropped. Only the
 * current record is held.
 */
export async function* records(path: string, delimiter: Delimiter): AsyncGenerator<string[]> {
  const stream = createReadStream(path);
  const decoder = new StringDecoder("utf8");
  let sep: string | undefined = delimiter === "auto" ? undefined : CHARS[delimiter];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let wasQuote = false; // the last char closed a quote: a following quote is an escaped one
  let skipLf = false;
  let started = false;
  let size = 0;
  let pending = "";

  const take = (text: string): string[][] => {
    const done: string[][] = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      if (++size > MAX_RECORD)
        throw new Refusal("A record is larger than 4 MiB: is a quote unclosed?");
      if (skipLf) {
        skipLf = false;
        if (ch === "\n") continue;
      }
      if (quoted) {
        if (ch === '"') {
          quoted = false;
          wasQuote = true;
        } else field += ch;
        continue;
      }
      if (ch === '"' && field === "" && !wasQuote) quoted = true;
      else if (ch === '"' && wasQuote) {
        field += '"';
        quoted = true;
        wasQuote = false;
      } else if (ch === sep) {
        row.push(field);
        field = "";
        wasQuote = false;
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r") skipLf = true;
        row.push(field);
        field = "";
        wasQuote = false;
        size = 0;
        if (row.length > 1 || row[0] !== "") done.push(row);
        row = [];
      } else {
        field += ch;
        wasQuote = false;
      }
    }
    return done;
  };

  try {
    for await (const chunk of stream) {
      let text = pending + decoder.write(chunk as Buffer);
      pending = "";
      if (!started) {
        if (text.length === 0) continue;
        started = true;
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
        sep ??= detect(text.slice(0, 8192));
      }
      for (const done of take(text)) yield done;
    }
    const rest = decoder.end();
    if (rest !== "") for (const done of take(rest)) yield done;
    if (field !== "" || row.length > 0) {
      row.push(field);
      yield row;
    }
  } finally {
    stream.destroy();
  }
}
