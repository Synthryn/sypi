/**
 * Meta addresses: `@kind/path[?query][:lines][:raw]` names something SyPi itself keeps (a session,
 * a job, a setting, a bundled page...) the way a path names a file. The runtime and the client parse
 * them with this one function, so the composer completes exactly what the model's tools resolve.
 * The `:lines` and `:raw` selectors are the same on plain file paths (`splitSelectors`).
 */

/** The kinds the core resolves; a reserved name always wins over a file or a package's own kind. */
export const META_KINDS = {
  agents:
    "other sessions (@agents/peers); with the subagents package, its agents: read, message, stop",
  session: "a saved session's transcript (?turns=-3&budget=4000&detail=brief)",
  out: "session scratch folder (nested files, any tool) and saved tool outputs of this run",
  jobs: "background commands: status, output, streams, stdin, mode",
  plugins: "installed packages, their docs and contributions",
  settings: "effective settings; a change needs approval (/save keeps it, else until restart)",
  docs: "SyPi's bundled documentation pages",
  skills: "skills selected for this run and their files",
  rules: "rule files the run was admitted with",
  git: "commits, tags, branches and the working diff of the workspace repository",
  help: "this list, the grammar, @help/addresses and @help/<tool>",
  history: "transcripts: @history/current, finished agents, imports (?turns=-3&budget=4000)",
  attachments: "files and images attached to this session's prompts (?q= asks about an image)",
  reply: "write Markdown to post a progress reply to the user without ending your turn",
  mcp: "MCP resources: @mcp/[<server>/]<percent-encoded uri>; each read needs the server's consent",
} as const;
export type MetaKind = keyof typeof META_KINDS;
export const META_KIND_NAMES: readonly string[] = Object.keys(META_KINDS);

/**
 * What stands behind a kind: real local files, text generated on demand, another party reached
 * through a package or the network, or live runtime state that a write controls.
 */
export type AddressBacking = "file" | "generated" | "remote" | "live";

/**
 * What may follow the path: `lines` takes `:` line selectors; `none` takes nothing; `opaque` takes
 * whatever the kind's own reader understands (query selectors, a range, or both).
 */
export type AddressSelector = "lines" | "none" | "opaque";

/** What a write reaches: workspace files, the session's artifacts, the agent's own agents, the user. */
export type AddressWriteScope = "workspace" | "sandbox" | "coordination" | "reply" | "settings";

/** How risky an address is to touch; a command's approval is judged at the highest tier it involves. */
export type AddressTier = "read" | "write" | "exec";

/** One piece of a line selector: `:N`, `:N-M`, `:N+K`, `:N-` (`to` is null) or `:-N` (the last N lines). */
export type RangePart =
  | { readonly from: number; readonly to: number | null }
  | { readonly tail: number };

/**
 * The selectors after the path: comma-joined line parts (1-based, inclusive) and/or `:raw`, which
 * asks for the text verbatim (no line numbers, no folding of skipped lines). `:raw` alone has no parts.
 */
export interface MetaRange {
  readonly parts: readonly RangePart[];
  readonly raw?: true;
}

export interface MetaAddress {
  /** A core kind, a package's namespace, or `file` for the `@./name` escape. */
  readonly kind: string;
  /** Path segments after the kind; empty lists the kind. For `file` the one segment is the file's path. */
  readonly path: readonly string[];
  readonly query: Readonly<Record<string, string>>;
  readonly range?: MetaRange;
}

export type MetaAddressResult =
  | { readonly ok: true; readonly address: MetaAddress }
  | {
      readonly ok: false;
      readonly error: string;
      /** The first segment names no kind: the caller may treat the text as a file or ordinary words. */
      readonly unknownKind?: true;
    };

/** Trailing sentence punctuation that is not part of an unquoted address. */
const TRAILING = /[.,;:!?)\]}'"]+$/u;
/** Every trailing `:raw` / `:digits,+-` segment, whether or not it is a valid selector. */
const SELECTORS = /(?::(?:raw|[0-9+,-]+))+$/u;
const SELECTORS_ONLY = /^(?::(?:raw|[0-9+,-]+))+$/u;
const SHAPES = "use N, N-M, N+K, N- or -N";

const fail = (error: string): MetaAddressResult => ({ ok: false, error });

function linePart(text: string, whole: string): RangePart | string {
  const lone = /^(\d+)$/u.exec(text);
  const span = /^(\d+)-(\d*)$/u.exec(text);
  const count = /^(\d+)\+(\d+)$/u.exec(text);
  const tail = /^-(\d+)$/u.exec(text);
  if (text === "") return `line selector ":${whole}" has an empty part; ${SHAPES}`;
  if (lone === null && span === null && count === null && tail === null)
    return `":${text}" is not a line selector; ${SHAPES}`;
  if (tail !== null) {
    const last = Number(tail[1]);
    return last < 1 ? `":${text}" asks for no lines; -N needs N of at least 1` : { tail: last };
  }
  const from = Number((lone ?? span ?? count)?.[1]);
  if (from < 1) return `":${text}" starts before line 1; lines count from 1`;
  if (lone !== null) return { from, to: from };
  if (count !== null) {
    const length = Number(count[2]);
    return length < 1
      ? `":${text}" asks for no lines; N+K needs K of at least 1`
      : { from, to: from + length - 1 };
  }
  if (span?.[2] === "") return { from, to: null };
  const to = Number(span?.[2]);
  return to < from ? `":${text}" ends before it starts` : { from, to };
}

/** The selectors in `:a:b` form (each segment `raw` or a comma list of line parts), or why they are wrong. */
function parseSelectors(text: string): MetaRange | string {
  const segments = text.slice(1).split(":");
  const lines = segments.filter((segment) => segment !== "raw");
  const raw = segments.length - lines.length;
  if (raw > 1) return 'selector ":raw" is given twice';
  if (lines.length > 1) return `one line selector per address; join parts with commas (${text})`;
  const parts: RangePart[] = [];
  for (const piece of lines[0]?.split(",") ?? []) {
    const part = linePart(piece, lines[0] ?? "");
    if (typeof part === "string") return part;
    parts.push(part);
  }
  return { parts, ...(raw === 1 ? { raw: true as const } : {}) };
}

/** `text` without its trailing `:lines` / `:raw` selectors, which are parsed; an error says what is wrong. */
function splitRange(text: string): { rest: string; range?: MetaRange } | { error: string } {
  const found = SELECTORS.exec(text);
  if (found === null) return { rest: text };
  const range = parseSelectors(found[0]);
  return typeof range === "string" ? { error: range } : { rest: text.slice(0, found.index), range };
}

function parseQuery(text: string): Record<string, string> {
  const query: Record<string, string> = {};
  for (const pair of text.split("&")) {
    if (pair === "") continue;
    const eq = pair.indexOf("=");
    query[decode(eq < 0 ? pair : pair.slice(0, eq))] = eq < 0 ? "" : decode(pair.slice(eq + 1));
  }
  return query;
}

/**
 * The path, `?query` and `:lines`/`:raw` selectors of a plain file path as written (no sentence
 * punctuation is trimmed, so `?q=.a[0]` keeps its bracket). An `error` names the bad selector.
 */
export function splitSelectors(
  text: string,
): { path: string; query: Record<string, string>; range?: MetaRange } | { error: string } {
  const split = splitRange(text);
  if ("error" in split) return split;
  const question = split.rest.indexOf("?");
  return {
    path: question < 0 ? split.rest : split.rest.slice(0, question),
    query: question < 0 ? {} : parseQuery(split.rest.slice(question + 1)),
    ...(split.range ? { range: split.range } : {}),
  };
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The message for a first segment that names no kind. */
export function unknownKindMessage(name: string, kinds: readonly string[]): string {
  return `unknown address kind "${name}"; kinds: ${kinds.join(", ")}. A file named like that is @./${name}`;
}

/**
 * Parses one address token (`@agents/peers`, `@session/abc?turns=-3`, `@out/report.md:10-40`,
 * `@"docs/a name"`, `@./agents`). `kinds` are every kind the caller resolves (core and packages');
 * a first segment outside them is an `unknownKind` error that lists them.
 */
export function parseMetaAddress(
  token: string,
  kinds: readonly string[] = META_KIND_NAMES,
): MetaAddressResult {
  if (!token.startsWith("@")) return fail("an address starts with @");
  let body = token.slice(1);
  let tail = "";
  if (body.startsWith('"')) {
    const close = body.indexOf('"', 1);
    if (close < 0) return fail("a quoted address needs a closing quote");
    tail = body.slice(close + 1);
    body = body.slice(1, close);
    if (tail !== "" && !SELECTORS_ONLY.test(tail))
      return fail("only :lines and :raw selectors may follow a quoted address");
  } else {
    body = body.replace(TRAILING, "");
  }
  if (body === "") return fail("an address needs a kind");
  const split = splitRange(tail === "" ? body : tail);
  if ("error" in split) return fail(split.error);
  const { range } = split;
  if (tail === "") body = split.rest;
  const question = body.indexOf("?");
  const pathText = question < 0 ? body : body.slice(0, question);
  const query = question < 0 ? {} : parseQuery(body.slice(question + 1));
  if (pathText.startsWith("./")) {
    const file = pathText.slice(2);
    if (file === "") return fail("@./ needs a file name");
    return {
      ok: true,
      address: { kind: "file", path: [file], query, ...(range ? { range } : {}) },
    };
  }
  const segments = pathText.split("/").filter((segment) => segment !== "");
  const [kind = "", ...rest] = segments;
  if (!kinds.includes(kind))
    return { ok: false, unknownKind: true, error: unknownKindMessage(kind, kinds) };
  if (rest.some((segment) => segment === "." || segment === ".."))
    return fail("an address path may not contain . or .. segments");
  return {
    ok: true,
    address: { kind, path: rest.map(decode), query, ...(range ? { range } : {}) },
  };
}

/** The canonical text of an address; names with spaces are quoted. */
export function formatMetaAddress(address: MetaAddress): string {
  const path =
    address.kind === "file"
      ? `./${address.path.join("/")}`
      : [address.kind, ...address.path].join("/");
  const query = Object.entries(address.query)
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const range = address.range === undefined ? "" : formatRange(address.range);
  const text = `${path}${query === "" ? "" : `?${query}`}`;
  return /\s/u.test(text) ? `@"${text}"${range}` : `@${text}${range}`;
}

/** `range` in its `:lines[:raw]` text; empty when it selects nothing. */
export function formatRange(range: MetaRange): string {
  const lines = range.parts
    .map((part) =>
      "tail" in part
        ? `-${part.tail}`
        : part.to === null
          ? `${part.from}-`
          : part.to === part.from
            ? `${part.from}`
            : `${part.from}-${part.to}`,
    )
    .join(",");
  return `${lines === "" ? "" : `:${lines}`}${range.raw ? ":raw" : ""}`;
}

/** Why `address` carries a selector its kind's grammar does not take, or undefined when it fits. */
export function selectorError(address: MetaAddress, selector: AddressSelector): string | undefined {
  if (selector === "opaque") return undefined;
  const label = formatMetaAddress({ kind: address.kind, path: address.path, query: {} });
  if (Object.keys(address.query).length > 0)
    return `${label} takes no ?query selectors${selector === "lines" ? "; only :lines and :raw" : ""}`;
  if (selector === "none" && address.range !== undefined) return `${label} takes no :lines range`;
  return undefined;
}
