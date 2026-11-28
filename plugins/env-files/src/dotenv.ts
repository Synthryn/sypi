export interface Entry {
  readonly key: string;
  readonly value: string;
  /** 1-based line the entry starts on. */
  readonly line: number;
}
export interface Problem {
  readonly line: number;
  /** Never quotes the line: it may hold a secret. */
  readonly reason: string;
}
export interface Parsed {
  readonly entries: readonly Entry[];
  readonly problems: readonly Problem[];
}

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/u;
const YAML_STYLE = /^[A-Za-z_][A-Za-z0-9_.-]*\s*:/u;
const QUOTES = new Set(['"', "'", "`"]);

/** Where the quoted value that starts at `from` of `text` ends, or -1. A double quote honours `\"`. */
function closing(text: string, from: number, quote: string): number {
  for (let at = from; at < text.length; at++) {
    if (text[at] === "\\" && quote === '"') at++;
    else if (text[at] === quote) return at;
  }
  return -1;
}

const unescape = (value: string) =>
  value.replace(/\\([nrt"\\])/gu, (_all, mark: string) =>
    mark === "n" ? "\n" : mark === "r" ? "\r" : mark === "t" ? "\t" : mark,
  );

/**
 * The entries of a dotenv file and the lines that are not valid in one: no `=`, a key that is not a
 * name, an unclosed quote, text after a closing quote. Quoted values may span lines.
 */
export function parseDotenv(source: string): Parsed {
  const text = source.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  const lines = text.split("\n");
  const entries: Entry[] = [];
  const problems: Problem[] = [];
  for (let at = 0; at < lines.length; at++) {
    const raw = lines[at] ?? "";
    const line = at + 1;
    const body = raw.trim();
    if (body === "" || body.startsWith("#")) continue;
    const declared = body.replace(/^export\s+/u, "");
    const eq = declared.indexOf("=");
    if (eq < 0) {
      problems.push({
        line,
        reason: YAML_STYLE.test(declared) ? "uses : instead of =" : "no = after the key",
      });
      continue;
    }
    const key = declared.slice(0, eq).trim();
    if (!KEY.test(key)) {
      problems.push({
        line,
        reason: YAML_STYLE.test(declared) ? "uses : instead of =" : "the key is not a valid name",
      });
      continue;
    }
    const rest = declared.slice(eq + 1).trimStart();
    const quote = rest[0];
    if (quote !== undefined && QUOTES.has(quote)) {
      // The value may run over several lines: look for its closing quote from here to the end.
      const from = lines.slice(at).join("\n");
      const after = raw.slice(raw.indexOf("=") + 1);
      const start = raw.length - after.length + (after.length - after.trimStart().length);
      const end = closing(from, start + 1, quote);
      if (end < 0) {
        problems.push({ line, reason: "the quote is never closed" });
        continue;
      }
      const tail =
        from
          .slice(end + 1)
          .split("\n", 1)[0]
          ?.trim() ?? "";
      if (tail !== "" && !tail.startsWith("#")) {
        problems.push({ line, reason: "text after the closing quote" });
        at += from.slice(0, end).split("\n").length - 1;
        continue;
      }
      const inner = from.slice(start + 1, end);
      entries.push({ key, value: quote === '"' ? unescape(inner) : inner, line });
      at += from.slice(0, end).split("\n").length - 1;
      continue;
    }
    entries.push({ key, value: rest.replace(/(^|\s)#.*$/u, "").trim(), line });
  }
  return { entries, problems };
}
