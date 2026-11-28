import { isPluginHostId } from "sypi/sdk/host";

export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];
export const MERGE_METHODS = [
  "merge",
  "rebase",
  "rebase-merge",
  "squash",
  "fast-forward-only",
] as const;
export const STATUS_MODES = ["off", "state", "counts"] as const;
export type StatusState = "success" | "failure" | "pending" | "warning";

export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
}
export interface WriteDestination extends Destination {
  /** The URL the user's POST destination was provisioned for. */
  readonly url: string;
  /** True when the destination covers every URL below `url` (a same-origin directory). */
  readonly prefix: boolean;
}

/** The words on the panel's buttons, each a setting. */
export const LABELS = {
  refresh: "Refresh",
  back: "Back",
  previous: "Previous",
  next: "Next",
  merge: "Merge",
  rerun: "Re-run",
  copy: "Copy link",
  post: "Post",
  discard: "Discard",
} as const;
export type LabelKey = keyof typeof LABELS;

/** Package settings (profile editor, Plugins, Review package settings). */
export interface Configuration {
  /** API root, e.g. https://git.example.org/api/v1 (no trailing slash). */
  readonly baseUrl: string;
  /** Default `owner/name` when a call names none and the workspace remote is not on this host. */
  readonly repository: string | undefined;
  readonly read: Destination;
  readonly writes: readonly WriteDestination[];
  /** Rows a list tool returns when the call names no `limit`. */
  readonly pageSize: number;
  /** Rows the /forge panel lists on a page. */
  readonly panelRows: number;
  /** Review comments a pull request shows. */
  readonly reviewComments: number;
  /** Files whose diff a pull request card draws; 0 draws none. */
  readonly diffFiles: number;
  /** Lines of each file's diff the card draws. */
  readonly diffLines: number;
  /** Lines of a job's log the run card draws, from the end. */
  readonly logLines: number;
  /** How the merge button merges. */
  readonly mergeMethod: (typeof MERGE_METHODS)[number];
  /** Whether a merge also deletes the pull request's branch. */
  readonly deleteBranch: boolean;
  readonly status: (typeof STATUS_MODES)[number];
  /** The word before the commit status in the status line. */
  readonly statusLabel: string;
  /** The words for each state in the status line. */
  readonly statusWords: Readonly<Record<StatusState, string>>;
  readonly statusTones: Readonly<Record<StatusState, Tone>>;
  /** Whether the status line reads again when a run settles. */
  readonly statusOnSettle: boolean;
  readonly labels: Readonly<Record<LabelKey, string>>;
}

export const SETUP =
  'Forgejo is not configured. Run the palette action "Connect a Git API" with the instance\'s API ' +
  "address (https://<host>/api/v1), the repository and a token; or set baseUrl and a read " +
  "destination in the package settings.";

const DEFAULT_WORDS: Record<StatusState, string> = {
  success: "passing",
  failure: "failing",
  pending: "running",
  warning: "warnings",
};
const DEFAULT_TONES: Record<StatusState, Tone> = {
  success: "success",
  failure: "danger",
  pending: "info",
  warning: "warning",
};

const bad = (what: string): never => {
  throw new Error(`Invalid Forgejo configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);
const only = (value: Record<string, unknown>, keys: readonly string[], what: string) => {
  if (Object.keys(value).some((key) => !keys.includes(key))) bad(`unknown field in ${what}`);
};
function destination(value: unknown, what: string): Destination {
  const entry = record(value, `${what} needs destinationId and destinationRevision`);
  only(entry, ["destinationId", "destinationRevision", "url", "urlPrefix"], what);
  const { destinationId, destinationRevision } = entry;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad(`${what} needs destinationId and destinationRevision`);
  return { destinationId: String(destinationId), destinationRevision: String(destinationRevision) };
}
const range = (value: unknown, what: string, low: number, high: number, fallback: number) => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < low || (value as number) > high)
    return bad(`${what} must be a whole number from ${low} to ${high}`);
  return value as number;
};
const choice = <T extends string>(value: unknown, what: string, options: readonly T[], base: T) => {
  if (value === undefined) return base;
  if (typeof value !== "string" || !options.includes(value as T))
    return bad(`${what} must be one of ${options.join(", ")}`);
  return value as T;
};
const flag = (value: unknown, what: string, fallback: boolean) => {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") return bad(`${what} must be true or false`);
  return value;
};
function words(value: unknown, what: string, max: number): string {
  if (typeof value !== "string" || value === "" || value.length > max)
    return bad(`${what} must be text of 1 to ${max} characters`);
  return value;
}
function byState<T extends string>(
  value: unknown,
  what: string,
  base: Record<StatusState, T>,
  check: (item: unknown, key: string) => T,
): Record<StatusState, T> {
  if (value === undefined) return base;
  const given = record(value, `${what} must map states to values`);
  only(given, Object.keys(base), what);
  const out = { ...base };
  for (const key of Object.keys(base) as StatusState[])
    if (given[key] !== undefined) out[key] = check(given[key], `${what}.${key}`);
  return out;
}

export const REPOSITORY = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;

/** The API root for an address typed as the instance (`https://host`) or as the API (`https://host/api/v1`). */
export function apiRoot(raw: string): string {
  const url = new URL(raw);
  const path = url.pathname.replace(/\/+$/u, "");
  return `${url.origin}${path.endsWith("/api/v1") ? path : `${path}/api/v1`}`;
}

const KEYS = [
  "baseUrl",
  "repository",
  "read",
  "writes",
  "pageSize",
  "panelRows",
  "reviewComments",
  "diffFiles",
  "diffLines",
  "logLines",
  "mergeMethod",
  "deleteBranch",
  "status",
  "statusLabel",
  "statusWords",
  "statusTones",
  "statusOnSettle",
  "labels",
];

/** Returns null when the package has not been configured yet. */
export function configuration(value: unknown): Configuration | null {
  if (value === null || value === undefined) return null;
  const input = record(value, "expected an object");
  only(input, KEYS, "settings");
  const raw = input["baseUrl"];
  if (typeof raw !== "string" || raw.length > 2048) bad("baseUrl must be a URL");
  const url = new URL(String(raw));
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    bad("baseUrl must be an http(s) URL without credentials, query or fragment");
  const baseUrl = apiRoot(String(raw));
  const repository = input["repository"];
  if (repository !== undefined && (typeof repository !== "string" || !REPOSITORY.test(repository)))
    bad("repository must look like owner/name");
  const writes = input["writes"] ?? [];
  if (!Array.isArray(writes) || writes.length > 64) bad("writes must be a list");
  const labels = input["labels"] === undefined ? {} : record(input["labels"], "labels");
  only(labels, Object.keys(LABELS), "labels");
  return {
    baseUrl,
    repository: repository as string | undefined,
    read: destination(input["read"], "read"),
    writes: (writes as unknown[]).map((entry) => {
      const target = record(entry, "write destination");
      const written = target["url"];
      if (typeof written !== "string" || !written.startsWith(`${baseUrl}/`))
        bad(`write destination url must be under ${baseUrl}/`);
      const prefix = flag(target["urlPrefix"], "urlPrefix", false);
      if (prefix && !String(written).endsWith("/")) bad("a urlPrefix write url must end with /");
      return { ...destination(target, "write destination"), url: String(written), prefix };
    }),
    pageSize: range(input["pageSize"], "pageSize", 1, 30, 5),
    panelRows: range(input["panelRows"], "panelRows", 1, 30, 8),
    reviewComments: range(input["reviewComments"], "reviewComments", 0, 20, 5),
    diffFiles: range(input["diffFiles"], "diffFiles", 0, 6, 3),
    diffLines: range(input["diffLines"], "diffLines", 10, 200, 40),
    logLines: range(input["logLines"], "logLines", 5, 200, 30),
    mergeMethod: choice(input["mergeMethod"], "mergeMethod", MERGE_METHODS, "merge"),
    deleteBranch: flag(input["deleteBranch"], "deleteBranch", false),
    status: choice(input["status"], "status", STATUS_MODES, "state"),
    statusLabel:
      input["statusLabel"] === undefined ? "ci" : words(input["statusLabel"], "statusLabel", 24),
    statusWords: byState(input["statusWords"], "statusWords", DEFAULT_WORDS, (item, key) =>
      words(item, key, 24),
    ),
    statusTones: byState(input["statusTones"], "statusTones", DEFAULT_TONES, (item, key) =>
      choice(item, key, TONES, "neutral"),
    ),
    statusOnSettle: flag(input["statusOnSettle"], "statusOnSettle", true),
    labels: Object.fromEntries(
      (Object.keys(LABELS) as LabelKey[]).map((key) => [
        key,
        labels[key] === undefined ? LABELS[key] : words(labels[key], `labels.${key}`, 32),
      ]),
    ) as Record<LabelKey, string>,
  };
}
