import { createReadStream } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { Refusal } from "./infer.ts";

const MAX_ELEMENT = 4 * 1024 * 1024;

const parse = (text: string, where: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Refusal(`${where} is not valid JSON.`);
  }
};

/**
 * The elements of a file whose top level is one array, streamed: a scanner tracks strings and
 * nesting so that only the element being read is held. Anything but an array is refused.
 */
export async function* elements(path: string): AsyncGenerator {
  const stream = createReadStream(path);
  const decoder = new StringDecoder("utf8");
  let opened = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let current = "";
  let index = 0;
  let closed = false;

  const finish = (): unknown[] => {
    const text = current.trim();
    current = "";
    if (text === "") return [];
    index++;
    return [parse(text, `Element ${index}`)];
  };

  const scan = (text: string): unknown[] => {
    const out: unknown[] = [];
    let from = 0;
    for (let i = 0; i < text.length && !closed; i++) {
      const ch = text.charAt(i);
      if (!opened) {
        if (ch === "\ufeff" || /\s/u.test(ch)) continue;
        if (ch !== "[") throw new Refusal("The file is not a JSON array: use the tree view.");
        opened = true;
        depth = 1;
        from = i + 1;
        continue;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) {
          current += text.slice(from, i);
          out.push(...finish());
          closed = true;
        }
      } else if (ch === "," && depth === 1) {
        current += text.slice(from, i);
        out.push(...finish());
        from = i + 1;
      }
    }
    if (opened && !closed) current += text.slice(from);
    if (current.length > MAX_ELEMENT) throw new Refusal("An element is larger than 4 MiB.");
    return out;
  };

  try {
    for await (const chunk of stream)
      for (const item of scan(decoder.write(chunk as Buffer))) yield item;
    for (const item of scan(decoder.end())) yield item;
    if (!opened) throw new Refusal("The file is empty.");
    if (!closed) throw new Refusal("The JSON array is not closed.");
  } finally {
    stream.destroy();
  }
}

/** The values of a file with one JSON value per line (blank lines skipped), streamed. */
export async function* lines(path: string): AsyncGenerator {
  const stream = createReadStream(path);
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let line = 0;
  const one = (text: string): unknown[] => {
    line++;
    return text.trim() === "" ? [] : [parse(text, `Line ${line}`)];
  };
  try {
    for await (const chunk of stream) {
      rest += decoder.write(chunk as Buffer);
      const parts = rest.split("\n");
      rest = parts.pop() ?? "";
      if (rest.length > MAX_ELEMENT) throw new Refusal("A line is larger than 4 MiB.");
      for (const part of parts) for (const item of one(part)) yield item;
    }
    rest += decoder.end();
    for (const item of one(rest)) yield item;
  } finally {
    stream.destroy();
  }
}
