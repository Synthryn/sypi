import { METHODS } from "./config.ts";

export interface Imported {
  readonly name: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface ImportResult {
  readonly requests: Imported[];
  /** `@name = value` lines of a .http file. */
  readonly variables: Record<string, string>;
  readonly notes: string[];
}

/** Headers the host adds from the destination's credential; a request cannot carry them. */
export const CREDENTIAL_HEADER =
  /^(?:authorization|proxy-authorization|cookie|x-api-key|api-key)$/iu;
const ANY_METHOD = [...METHODS, "HEAD", "OPTIONS"];
const REQUEST_LINE = new RegExp(
  `^(${ANY_METHOD.join("|")})\\s+(\\S+)(?:\\s+HTTP/[\\d.]+)?\\s*$`,
  "u",
);

const slug = (method: string, url: string) => {
  const path = URL.canParse(url) ? new URL(url).pathname : url.replace(/^\{\{[^}]*\}\}/u, "");
  return `${method} ${path === "" ? "/" : path}`.slice(0, 80);
};

/** Keeps a header unless it carries a credential; the dropped ones are reported. */
function addHeader(headers: Record<string, string>, name: string, value: string, notes: string[]) {
  if (CREDENTIAL_HEADER.test(name))
    notes.push(
      `Left out the ${name} header: a credential is stored on the destination, never in a request.`,
    );
  else headers[name] = value;
}

/** A .http / .rest file: `###` separated requests, `# @name` labels, `@var = value` lines, `{{var}}` references. */
export function parseHttpFile(source: string): ImportResult {
  const requests: Imported[] = [];
  const variables: Record<string, string> = {};
  const notes: string[] = [];
  const blocks = source.replace(/\r\n?/gu, "\n").split(/^#{3,}.*$/mu);
  const titles = [...source.replace(/\r\n?/gu, "\n").matchAll(/^#{3,}[ \t]*(.*)$/gmu)].map((m) =>
    (m[1] ?? "").trim(),
  );
  blocks.forEach((block, at) => {
    const lines = block.split("\n");
    let name = at > 0 ? (titles[at - 1] ?? "") : "";
    let index = 0;
    // Leading comments, blank lines and file variables come before the request line.
    for (; index < lines.length; index++) {
      const line = (lines[index] as string).trim();
      const label = /^(?:#|\/\/)\s*@name\s+(\S.*)$/u.exec(line);
      const define = /^@([\w.-]+)\s*=\s*(.*)$/u.exec(line);
      if (label) name = (label[1] as string).trim();
      else if (define) variables[define[1] as string] = (define[2] as string).trim();
      else if (line !== "" && !line.startsWith("#") && !line.startsWith("//")) break;
    }
    const first = (lines[index] ?? "").trim();
    if (first === "") return;
    const parsed = REQUEST_LINE.exec(first);
    const bare = /^(https?:\/\/\S+|\{\{[^}]+\}\}\S*)(?:\s+HTTP\/[\d.]+)?$/u.exec(first);
    if (!parsed && !bare) {
      notes.push(
        `Skipped a block that does not start with a request line: “${first.slice(0, 60)}”.`,
      );
      return;
    }
    const method = parsed ? (parsed[1] as string) : "GET";
    let url = parsed ? (parsed[2] as string) : (bare?.[1] as string);
    index++;
    // A query may continue on the next lines.
    while (/^\s+[?&]/u.test(lines[index] ?? "")) url += (lines[index++] as string).trim();
    url = url.replace(/\s+HTTP\/[\d.]+$/u, "");
    const headers: Record<string, string> = {};
    for (; index < lines.length && (lines[index] as string).trim() !== ""; index++) {
      const header = /^([!#$%&'*+.^_`|~\w-]+)\s*:\s*(.*)$/u.exec((lines[index] as string).trim());
      if (header) addHeader(headers, header[1] as string, header[2] as string, notes);
    }
    const body = lines.slice(index).join("\n").trim();
    if (/^<\s/u.test(body))
      notes.push(
        `${name || slug(method, url)}: a body read from a file (“${body.slice(0, 40)}”) was not imported.`,
      );
    requests.push({
      name: name || slug(method, url),
      method,
      url,
      headers,
      body: /^<\s/u.test(body) ? "" : body,
    });
  });
  return { requests, variables, notes };
}

/** Splits a shell command into words: single and double quotes, `$'…'`, backslash escapes and line continuations. */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  const text = command.replace(/\\\r?\n/gu, " ");
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    if (char === "'" || (char === "$" && text[at + 1] === "'")) {
      if (char === "$") at++;
      const dollar = char === "$";
      let end = at + 1;
      let out = "";
      for (; end < text.length && text[end] !== "'"; end++) {
        if (dollar && text[end] === "\\" && end + 1 < text.length) {
          const next = text[++end] as string;
          out += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
        } else out += text[end];
      }
      word = (word ?? "") + out;
      at = end;
    } else if (char === '"') {
      let end = at + 1;
      let out = "";
      for (; end < text.length && text[end] !== '"'; end++) {
        if (text[end] === "\\" && /["\\$`\n]/u.test(text[end + 1] ?? "")) end++;
        out += text[end];
      }
      word = (word ?? "") + out;
      at = end;
    } else if (/\s/u.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (char === "\\" && at + 1 < text.length) word = (word ?? "") + text[++at];
    else word = (word ?? "") + char;
  }
  if (word !== undefined) words.push(word);
  return words;
}

const WITH_VALUE_IGNORED = new Set([
  "-o",
  "--output",
  "-m",
  "--max-time",
  "--connect-timeout",
  "-w",
  "--write-out",
  "--retry",
  "-x",
  "--proxy",
  "--cacert",
  "--cert",
  "--key",
  "-T",
  "--upload-file",
  "--resolve",
  "-K",
  "--config",
]);

/** One `curl …` command as a request. */
export function parseCurl(command: string): ImportResult {
  const words = shellWords(command.trim());
  const notes: string[] = [];
  if (words[0] !== "curl") throw new Error("Not a curl command: it must start with `curl`.");
  let method = "";
  let url = "";
  const headers: Record<string, string> = {};
  const data: string[] = [];
  let query = false;
  let head = false;
  for (let at = 1; at < words.length; at++) {
    const word = words[at] as string;
    const inline = /^(--[\w-]+)=(.*)$/su.exec(word);
    const option = inline ? (inline[1] as string) : word;
    const value = () => (inline ? (inline[2] as string) : (words[++at] ?? ""));
    if (option === "-X" || option === "--request") method = value().toUpperCase();
    else if (option === "-H" || option === "--header") {
      const text = value();
      const colon = text.indexOf(":");
      if (colon > 0)
        addHeader(headers, text.slice(0, colon).trim(), text.slice(colon + 1).trim(), notes);
    } else if (
      ["-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode"].includes(
        option,
      )
    )
      data.push(value());
    else if (option === "--json") {
      data.push(value());
      headers["Content-Type"] ??= "application/json";
      headers["Accept"] ??= "application/json";
    } else if (option === "-u" || option === "--user") {
      value();
      notes.push(
        "Left out the -u credentials: a credential is stored on the destination, never in a request.",
      );
    } else if (option === "-b" || option === "--cookie") {
      value();
      notes.push(
        "Left out the cookie: a credential is stored on the destination, never in a request.",
      );
    } else if (option === "-A" || option === "--user-agent") headers["User-Agent"] = value();
    else if (option === "-e" || option === "--referer") headers["Referer"] = value();
    else if (option === "-G" || option === "--get") query = true;
    else if (option === "-I" || option === "--head") head = true;
    else if (option === "--url") url = value();
    else if (option === "-F" || option === "--form") {
      value();
      notes.push("A multipart form (-F) was not imported: only text bodies are supported.");
    } else if (WITH_VALUE_IGNORED.has(option)) value();
    else if (word.startsWith("-")) continue;
    else if (url === "") url = word;
  }
  if (url === "") throw new Error("The curl command has no URL.");
  let body = data.join("&");
  if (query && body !== "") {
    url += `${url.includes("?") ? "&" : "?"}${body}`;
    body = "";
  }
  const chosen = head ? "HEAD" : method || (body !== "" ? "POST" : "GET");
  if (
    body !== "" &&
    headers["Content-Type"] === undefined &&
    !Object.keys(headers).some((n) => n.toLowerCase() === "content-type")
  )
    headers["Content-Type"] = /^\s*[{[]/u.test(body)
      ? "application/json"
      : "application/x-www-form-urlencoded";
  return {
    requests: [{ name: slug(chosen, url), method: chosen, url, headers, body }],
    variables: {},
    notes,
  };
}

/** Picks the format from what the text looks like: a command starting with `curl`, else a .http file. */
export function parseAny(text: string, format: "auto" | "http" | "curl" = "auto"): ImportResult {
  const curl = format === "curl" || (format === "auto" && /^\s*curl\s/u.test(text));
  return curl ? parseCurl(text) : parseHttpFile(text);
}
