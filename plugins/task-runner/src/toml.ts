/** Table name (dots, quotes removed) to its keys with each value as written. */
export type Tables = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The text before a comment, honouring quotes. */
function stripComment(line: string): string {
  let quote = "";
  for (let at = 0; at < line.length; at++) {
    const char = line[at] as string;
    if (quote !== "") {
      if (char === "\\" && quote === '"') at++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "#") return line.slice(0, at);
  }
  return line;
}

/** The segments of a dotted key, honouring quotes, so `tasks."a.b"` is two. */
function segments(name: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  for (const char of name) {
    if (quote !== "") {
      if (char === quote) quote = "";
      else current += char;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ".") {
      parts.push(current.trim());
      current = "";
    } else current += char;
  }
  parts.push(current.trim());
  return parts;
}

/**
 * A small TOML reader for finding tables and their keys: values stay as written (multi-line arrays
 * and strings are joined), nothing is evaluated. Enough to list tasks; not a validator.
 */
export function parseTables(text: string): Tables {
  const tables = new Map<string, Map<string, string>>();
  let table = new Map<string, string>();
  tables.set("", table);
  let key = "";
  let value = "";
  let depth = 0;
  let literal = "";
  const finish = () => {
    if (key !== "") table.set(key, value.trim());
    key = "";
    value = "";
  };
  for (const raw of text.split(/\r?\n/u)) {
    if (key !== "") {
      // Inside a multi-line value: track the multi-line string or bracket that keeps it open.
      value += `\n${raw}`;
      depth = track(literal === "" ? stripComment(raw) : raw, depth, literal, (next) => {
        literal = next;
      });
      if (depth <= 0 && literal === "") finish();
      continue;
    }
    const line = stripComment(raw).trim();
    const header = /^\[\[?(.+?)\]\]?$/u.exec(line);
    if (header) {
      table = new Map();
      tables.set(segments(header[1] as string).join("."), table);
      continue;
    }
    const pair =
      /^((?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=\s*(.*)$/u.exec(
        line,
      );
    if (!pair) continue;
    key = segments(pair[1] as string).join(".");
    value = pair[2] as string;
    literal = "";
    depth = track(value, 0, "", (next) => {
      literal = next;
    });
    if (depth <= 0 && literal === "") finish();
  }
  finish();
  return tables;
}

/** Bracket depth after a line, and the multi-line string quote still open (`"""` or `'''`). */
function track(line: string, depth: number, open: string, setOpen: (quote: string) => void) {
  let quote = open;
  let at = 0;
  while (at < line.length) {
    const rest = line.slice(at);
    if (quote !== "") {
      const end = rest.indexOf(quote);
      if (end < 0) break;
      at += end + 3;
      quote = "";
      continue;
    }
    const char = line[at] as string;
    if (rest.startsWith('"""') || rest.startsWith("'''")) {
      quote = rest.slice(0, 3);
      at += 3;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = line.indexOf(char, at + 1);
      at = end < 0 ? line.length : end + 1;
      continue;
    }
    if (char === "#") break;
    if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") depth--;
    at++;
  }
  setOpen(quote);
  return depth;
}

/** The text of a plain string value, else the value as written. */
export function plain(value: string | undefined): string {
  if (value === undefined) return "";
  const single = /^(["'])(.*)\1$/su.exec(value);
  return single ? (single[2] as string) : value;
}

/** The first string inside a value: `"a"` or `["a", "b"]` give a and `{ help = "x" }` gives x. */
export function firstString(value: string | undefined): string {
  const match = /(["'])((?:\\.|(?!\1).)*)\1/su.exec(value ?? "");
  return match ? (match[2] as string) : "";
}

/** Every string inside a value: the items of an array of strings. */
export function strings(value: string | undefined): string[] {
  return [...(value ?? "").matchAll(/(["'])((?:\\.|(?!\1).)*?)\1/gsu)].map((m) => m[2] as string);
}
