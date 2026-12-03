export interface Entry {
  readonly path: string;
  readonly size: number | undefined;
  readonly dir: boolean;
}

/** What a reader-style result says about a file: every part is optional. */
export interface Reading {
  readonly type: string;
  /** A short outcome (an HTTP status, say) drawn as a chip beside the type, coloured by `tone`. */
  readonly status: string;
  readonly tone: "success" | "warning" | "danger" | "info" | "neutral";
  readonly path: string;
  readonly size: number | undefined;
  readonly count: number | undefined;
  readonly summary: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly entries: readonly Entry[];
  readonly meta: readonly (readonly [string, string])[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const shown = (value: unknown): string =>
  typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);

function metaOf(value: unknown): readonly (readonly [string, string])[] {
  if (Array.isArray(value)) {
    return value.flatMap((item): [string, string][] =>
      isObject(item) && typeof item["key"] === "string"
        ? [[item["key"], shown(item["value"])]]
        : [],
    );
  }
  return isObject(value) ? Object.entries(value).map(([key, item]) => [key, shown(item)]) : [];
}

/** The object or list inside a JSON reader's text; `undefined` when it is cut off or only a scalar. */
export function jsonOf(source: string): object | undefined {
  try {
    const value: unknown = JSON.parse(source);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

const segmentsOf = (path: string): string[] =>
  path.split("/").filter((part) => part !== "" && part !== ".");

/** Folders before files at each level, then by name; a folder comes before what it holds. */
function treeOrder(a: Entry, b: Entry): number {
  const [left, right] = [segmentsOf(a.path), segmentsOf(b.path)];
  for (let at = 0; at < Math.min(left.length, right.length); at++) {
    if (left[at] === right[at]) continue;
    const folder = (parts: readonly string[], entry: Entry) => parts.length > at + 1 || entry.dir;
    const [leftFolder, rightFolder] = [folder(left, a), folder(right, b)];
    if (leftFolder !== rightFolder) return leftFolder ? -1 : 1;
    return (left[at] ?? "").localeCompare(right[at] ?? "");
  }
  return left.length - right.length;
}

/**
 * Archive entries as the tree they are: `./` prefixes dropped, listed folder by folder (an archive's
 * own order is the order it was packed in), with each folder above its contents drawn once even when
 * the archive lists only files.
 */
function withParents(entries: readonly Entry[]): readonly Entry[] {
  const seen = new Set<string>();
  return entries
    .flatMap((entry): Entry[] => {
      const path = segmentsOf(entry.path).join("/");
      return path === "" ? [] : [{ ...entry, path }];
    })
    .toSorted(treeOrder)
    .flatMap((entry) => {
      const parts = entry.path.split("/");
      const above: Entry[] = [];
      for (let at = 1; at < parts.length; at++) {
        const path = parts.slice(0, at).join("/");
        if (!seen.has(path)) {
          seen.add(path);
          above.push({ path, size: undefined, dir: true });
        }
      }
      if (entry.dir) {
        if (seen.has(entry.path)) return above;
        seen.add(entry.path);
      }
      return [...above, entry];
    });
}

/**
 * The JSON a tool returned, when it is an object or a list; `undefined` for plain text, so the card
 * keeps drawing it as the text it is.
 */
export function parseJsonResult(output: string): unknown {
  const trimmed = output.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What a program's run reports: the command, how it ended and what it printed. */
export interface CommandOutput {
  readonly command: string;
  readonly host: string;
  /** `null` when it never exited with a code (killed, timed out, refused). */
  readonly exitCode: number | null;
  readonly durationMs: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  readonly signal: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly refused: boolean;
}

/**
 * A command-output result (`command`, `exitCode`, `stdout` and/or `stderr`, as the ssh package's
 * `ssh.exec` returns); `undefined` for any other object.
 */
export function commandOutputOf(value: unknown): CommandOutput | undefined {
  if (!isObject(value) || typeof value["command"] !== "string" || !("exitCode" in value))
    return undefined;
  if (typeof value["stdout"] !== "string" && typeof value["stderr"] !== "string") return undefined;
  const code = value["exitCode"];
  if (code !== null && typeof code !== "number") return undefined;
  return {
    command: value["command"],
    host: text(value["host"]),
    exitCode: code,
    durationMs: num(value["durationMs"]),
    stdout: text(value["stdout"]),
    stderr: text(value["stderr"]),
    signal: text(value["signal"]),
    timedOut: value["timedOut"] === true,
    truncated: value["truncated"] === true,
    refused: value["refused"] === true,
  };
}

/** A field that says nothing beside the others: off, absent or empty. */
const quiet = (item: unknown): boolean =>
  item === null || item === false || item === "" || (Array.isArray(item) && item.length === 0);

const TONES: Readonly<Record<string, Reading["tone"]>> = {
  ok: "success",
  refused: "warning",
  failed: "danger",
  error: "danger",
};

/**
 * A tool's outcome (`status` and a message in `text`, plus flags): the message with the status as a
 * chip, and only the fields that say something beside it (a `false`, `null` or empty flag does not).
 */
function outcomeOf(value: Record<string, unknown>): Reading | undefined {
  const [status, message] = [value["status"], value["text"]];
  if (typeof status !== "string" || typeof message !== "string" || message === "") return undefined;
  const skip = new Set([
    "status",
    "text",
    "truncated",
    ...(status === "refused" ? ["refused"] : []),
  ]);
  return {
    type: "",
    status,
    tone: TONES[status] ?? "neutral",
    path: "",
    size: undefined,
    count: undefined,
    summary: message,
    text: "",
    truncated: value["truncated"] === true,
    columns: [],
    rows: [],
    entries: [],
    meta: Object.entries(value)
      .filter(([key, item]) => !skip.has(key) && !quiet(item))
      .map(([key, item]) => [key, shown(item)]),
  };
}

/** A result in the reader shape (a `type` or `kind`, with a summary, path, rows or entries), else `undefined`. */
export function readingOf(value: unknown): Reading | undefined {
  if (!isObject(value)) return undefined;
  const type = text(value["type"]) || text(value["kind"]);
  // A bare `{ text, truncated }` (command-style output) reads as its text, not as key/value rows.
  const bareText =
    typeof value["text"] === "string" &&
    Object.keys(value).every((k) => k === "text" || k === "truncated");
  if (type === "" && bareText) {
    return {
      type: "",
      status: "",
      tone: "neutral",
      path: "",
      size: undefined,
      count: undefined,
      summary: "",
      text: text(value["text"]),
      truncated: value["truncated"] === true,
      columns: [],
      rows: [],
      entries: [],
      meta: [],
    };
  }
  const outcome = outcomeOf(value);
  if (type === "" && outcome !== undefined) return outcome;
  const known = ["summary", "path", "rows", "entries", "columns"].some((key) => key in value);
  if (type === "" || !known) return undefined;
  const rows = Array.isArray(value["rows"])
    ? value["rows"].map((row) => (Array.isArray(row) ? row.map(shown) : [shown(row)]))
    : [];
  const entries = Array.isArray(value["entries"])
    ? value["entries"].flatMap((item): Entry[] =>
        isObject(item) && typeof item["path"] === "string"
          ? [{ path: item["path"], size: num(item["size"]), dir: item["dir"] === true }]
          : [],
      )
    : [];
  const tone = text(value["tone"]);
  return {
    type,
    // A status that only repeats the type says nothing more.
    status: text(value["status"]) === type ? "" : text(value["status"]),
    tone:
      tone === "success" || tone === "warning" || tone === "danger" || tone === "info"
        ? tone
        : "neutral",
    path: text(value["path"]),
    size: num(value["size"]),
    count: num(value["count"]),
    summary: text(value["summary"]),
    // The text a summary already says word for word is drawn once.
    text: text(value["text"]) === text(value["summary"]) ? "" : text(value["text"]),
    truncated: value["truncated"] === true,
    columns: Array.isArray(value["columns"]) ? value["columns"].map(shown) : [],
    rows,
    entries: withParents(entries),
    meta: metaOf(value["meta"] ?? value["metadata"]),
  };
}

/** One entry as the tree draws it: the name indented by how deep it sits, directories with a slash. */
export function treeRow(entry: Entry): { readonly depth: number; readonly name: string } {
  const parts = entry.path.split("/").filter((part) => part !== "");
  const name = parts.at(-1) ?? entry.path;
  return { depth: Math.max(0, parts.length - 1), name: entry.dir ? `${name}/` : name };
}

/** Whether `value` is a list of flat objects that share their keys, which reads as a table. */
export function tableOfObjects(
  value: unknown,
):
  | { readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | undefined {
  if (!Array.isArray(value) || value.length < 2 || !value.every(isObject)) return undefined;
  const columns = Object.keys(value[0] ?? {});
  const flat = value.every(
    (item) =>
      Object.keys(item).length === columns.length &&
      columns.every((key) => key in item && (typeof item[key] !== "object" || item[key] === null)),
  );
  return columns.length === 0 || !flat
    ? undefined
    : { columns, rows: value.map((item) => columns.map((key) => shown(item[key]))) };
}

/** One hit of a structural search: where it is and the code that matched. */
export interface Hit {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly captures: readonly (readonly [string, string])[];
}

/** A search result: the hits (in file order) with how many there are and what the tool said. */
export interface Search {
  readonly pattern: string;
  readonly language: string;
  readonly count: number;
  readonly files: number;
  readonly truncated: boolean;
  readonly message: string;
  readonly hits: readonly Hit[];
}

/**
 * A search result (`matches`, each with a `path`, `startLine` and `text`); `undefined` for any other
 * object. An empty list reads as a search only when the tool counted it or said why it is empty.
 */
export function searchOf(value: unknown): Search | undefined {
  if (!isObject(value) || !Array.isArray(value["matches"])) return undefined;
  const hits: Hit[] = [];
  for (const item of value["matches"]) {
    const line = isObject(item) ? num(item["startLine"]) : undefined;
    if (!isObject(item) || typeof item["path"] !== "string" || line === undefined) return undefined;
    hits.push({
      path: item["path"],
      startLine: line,
      endLine: num(item["endLine"]) ?? line,
      text: text(item["text"]),
      captures: metaOf(item["captures"]),
    });
  }
  const count = num(value["count"]);
  const message = text(value["message"]);
  if (hits.length === 0 && count === undefined && message === "") return undefined;
  return {
    pattern: text(value["pattern"]),
    language: text(value["language"]),
    count: count ?? hits.length,
    files: num(value["files"]) ?? new Set(hits.map((hit) => hit.path)).size,
    truncated: value["truncated"] === true,
    message,
    hits,
  };
}
