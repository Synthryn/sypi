/**
 * Meta addresses: `@kind/path[?query][:range]` names something SyPi itself keeps (a session, a job,
 * a setting, a bundled page...) the way a path names a file. The runtime and the client parse them
 * with this one function, so the composer completes exactly what the model's tools resolve.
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
 * What may follow the path: `lines` takes a `:from-to` range; `none` takes nothing; `opaque` takes
 * whatever the kind's own reader understands (query selectors, a range, or both).
 */
export type AddressSelector = "lines" | "none" | "opaque";

/** What a write reaches: workspace files, the session's artifacts, the agent's own agents, the user. */
export type AddressWriteScope = "workspace" | "sandbox" | "coordination" | "reply" | "settings";

/** How risky an address is to touch; a command's approval is judged at the highest tier it involves. */
export type AddressTier = "read" | "write" | "exec";

/** `:from-to` after the path: 1-based inclusive lines, or the entries of a listing. */
export interface MetaRange {
  readonly from: number;
  readonly to?: number;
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
const RANGE = /:(\d+)(?:-(\d*))?$/u;

const fail = (error: string): MetaAddressResult => ({ ok: false, error });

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
    if (tail !== "" && !/^(?::\d+(?:-\d*)?)?$/u.test(tail))
      return fail("only a :from-to range may follow a quoted address");
  } else {
    body = body.replace(TRAILING, "");
  }
  if (body === "") return fail("an address needs a kind");
  const ranged = RANGE.exec(tail === "" ? body : tail);
  let range: MetaRange | undefined;
  if (ranged !== null) {
    const from = Number(ranged[1]);
    const to = ranged[2] === undefined || ranged[2] === "" ? undefined : Number(ranged[2]);
    if (from < 1 || (to !== undefined && to < from))
      return fail("a range is :from or :from-to with lines counted from 1");
    range = { from, ...(to === undefined ? {} : { to }) };
    if (tail === "") body = body.slice(0, ranged.index);
  }
  const question = body.indexOf("?");
  const pathText = question < 0 ? body : body.slice(0, question);
  const query: Record<string, string> = {};
  if (question >= 0) {
    for (const pair of body.slice(question + 1).split("&")) {
      if (pair === "") continue;
      const eq = pair.indexOf("=");
      query[decode(eq < 0 ? pair : pair.slice(0, eq))] = eq < 0 ? "" : decode(pair.slice(eq + 1));
    }
  }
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
  const range =
    address.range === undefined
      ? ""
      : `:${address.range.from}${address.range.to === undefined ? "" : `-${address.range.to}`}`;
  const text = `${path}${query === "" ? "" : `?${query}`}`;
  return /\s/u.test(text) ? `@"${text}"${range}` : `@${text}${range}`;
}

/** Why `address` carries a selector its kind's grammar does not take, or undefined when it fits. */
export function selectorError(address: MetaAddress, selector: AddressSelector): string | undefined {
  if (selector === "opaque") return undefined;
  const label = formatMetaAddress({ kind: address.kind, path: address.path, query: {} });
  if (Object.keys(address.query).length > 0)
    return `${label} takes no ?query selectors${selector === "lines" ? "; only :from-to lines" : ""}`;
  if (selector === "none" && address.range !== undefined) return `${label} takes no :from-to range`;
  return undefined;
}
