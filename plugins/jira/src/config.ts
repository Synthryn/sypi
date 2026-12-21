import { isPluginHostId } from "@synthryn/sypi/sdk/host";
import manifest from "../sypi-plugin.json" with { type: "json" };

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
/** Jira's status categories: the three colours every workflow status falls into. */
export const CATEGORIES = ["new", "indeterminate", "done"] as const;
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];
export const CLIENT_BUTTONS = ["insert", "copy"] as const;
const FLAVORS = ["auto", "cloud", "datacenter"] as const;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The site root every request goes under, no trailing slash (the setup's address when not set). */
  readonly site: string;
  /** Cloud (REST v3, Atlassian document format) or Data Center / Server (REST v2, wiki markup). */
  readonly flavor: "cloud" | "datacenter";
  /** Project key used when a call names none; empty means every project. */
  readonly project: string;
  /** Issue type a created issue gets when the call names none. */
  readonly issueType: string;
  /** Named JQL queries: shown as panel buttons and usable as the `preset` of a search. */
  readonly jqlPresets: Readonly<Record<string, string>>;
  /** Rows a search returns when the call gives no limit. */
  readonly limit: number;
  /** Issues the panel fetches before grouping them by status. */
  readonly panelFetch: number;
  /** Issues listed under each status in the panel. */
  readonly panelItems: number;
  /** Comments an issue view returns. */
  readonly commentsShown: number;
  /** Characters of an issue's description kept. */
  readonly descriptionChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
  /** Whether the linked issue is noted to the model on each request. */
  readonly linkInPrompt: boolean;
  /** Whether the linked issue shows in the status line. */
  readonly statusSegment: boolean;
  /** Whether the status line and the panel's chips are coloured by the status category. */
  readonly tones: boolean;
  /** Status line text: {identifier}, {state}, {title}. */
  readonly segmentFormat: string;
  /** Chip colour of a status category. */
  readonly stateTones: Readonly<Record<string, Tone>>;
  /** The buttons that fill the message or copy: "insert" the key, "copy" the link. */
  readonly clientButtons: readonly string[];
}

export const MINE = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";

export const SETUP =
  "Jira is not connected. Run the palette action “Connect an HTTP API” with your site address " +
  "(https://your-site.atlassian.net, or your Data Center address) and your credentials. For Data Center use a personal access token " +
  "with the `Bearer` scheme; for Jira Cloud the `basic` scheme: type your email and the API token separately " +
  '(the host sends them as Basic authentication). Or list consented destinations under "destinations" in the package settings.';

/** What the manifest declares for the settings form: the same bounds, defaults and keys the host validates and draws. */
const declared: readonly {
  readonly id: string;
  readonly kind: string;
  readonly min?: number;
  readonly max?: number;
  readonly default?: unknown;
}[] = manifest.settings;
const ofKind = (kind: string) => declared.filter((field) => field.kind === kind);
const RANGES: Readonly<Record<string, readonly [number, number]>> = Object.fromEntries(
  ofKind("integer").map((field) => [field.id, [field.min ?? 0, field.max ?? 0] as const]),
);
const FLAGS = ofKind("boolean").map((field) => field.id);
const DEFAULTS: Omit<Configuration, "destinations" | "site" | "flavor"> = {
  project: "",
  issueType: "Task",
  jqlPresets: {},
  segmentFormat: "{identifier} · {state}",
  stateTones: { new: "info", indeterminate: "warning", done: "success" },
  clientButtons: ["insert", "copy"],
  ...(Object.fromEntries(
    [...ofKind("integer"), ...ofKind("boolean")].map((field) => [field.id, field.default]),
  ) as Pick<
    Configuration,
    | "limit"
    | "panelFetch"
    | "panelItems"
    | "commentsShown"
    | "descriptionChars"
    | "timeoutSeconds"
    | "linkInPrompt"
    | "statusSegment"
    | "tones"
  >),
};
const KNOWN = [
  "destinations",
  "jqlPresets",
  "stateTones",
  "clientButtons",
  ...declared.map((field) => field.id),
];

const bad = (what: string): never => {
  throw new Error(`Invalid Jira configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);
const oneOf = (list: readonly string[], value: unknown): boolean =>
  typeof value === "string" && list.includes(value);

function destination(entry: unknown): Destination {
  const item = record(entry, "a destination must be an object");
  const { destinationId, destinationRevision, method, url } = item;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad("a destination needs destinationId and destinationRevision");
  if (!oneOf(METHODS, method)) bad("a destination method is unknown");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    bad("a destination url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: method as Destination["method"],
    url: String(url),
  };
}

const siteUrl = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !URL.canParse(value) || !/^https?:\/\//iu.test(value))
    bad(`${what} must be an http(s) URL`);
  const url = new URL(String(value));
  if (url.username || url.password || url.search || url.hash)
    bad(`${what} must have no credentials, query or fragment`);
  return url.href.replace(/\/+$/u, "");
};

/** The settings object, or null while the package has not been connected (no destinations). */
export function configuration(value: unknown): Configuration | null {
  if (value === null || value === undefined) return null;
  const input = record(value, "expected an object");
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 32) bad("destinations must be a list");
  const destinations = (listed as unknown[]).map(destination);
  if (destinations.length === 0) return null;
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") bad(`${key} must be true or false`);
    out[key] = given;
  }
  // Without a site the setup's address is the site: the shortest GET destination.
  const site =
    input["site"] !== undefined
      ? siteUrl(input["site"], "site")
      : siteUrl(
          destinations
            .filter((entry) => entry.method === "GET")
            .toSorted((a, b) => a.url.length - b.url.length)[0]?.url ?? destinations[0]?.url,
          "a destination url",
        );
  const flavor = input["flavor"] ?? "auto";
  if (!oneOf(FLAVORS, flavor)) bad(`flavor is one of ${FLAVORS.join(", ")}`);
  const project = input["project"];
  if (project !== undefined) {
    if (typeof project !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,31}$|^$/u.test(project))
      bad("project must be a project key such as ENG");
    out["project"] = (project as string).toUpperCase();
  }
  const issueType = input["issueType"];
  if (issueType !== undefined) {
    if (typeof issueType !== "string" || issueType.trim() === "" || issueType.length > 60)
      bad("issueType must be an issue type name such as Task");
    out["issueType"] = issueType;
  }
  const presets = input["jqlPresets"];
  if (presets !== undefined) {
    const given = record(presets, "jqlPresets must be an object of name to JQL");
    if (Object.keys(given).length > 12) bad("jqlPresets holds at most 12 queries");
    for (const [name, jql] of Object.entries(given))
      if (
        name.trim() === "" ||
        name.length > 40 ||
        typeof jql !== "string" ||
        jql.trim() === "" ||
        jql.length > 500
      )
        bad("a jqlPresets entry is a name up to 40 characters and JQL up to 500");
    out["jqlPresets"] = given;
  }
  const segment = input["segmentFormat"];
  if (segment !== undefined) {
    if (typeof segment !== "string" || segment.length > 100)
      bad("segmentFormat must be short text");
    out["segmentFormat"] = segment;
  }
  const tones = input["stateTones"];
  if (tones !== undefined) {
    const given = record(tones, "stateTones must be an object");
    for (const [category, tone] of Object.entries(given))
      if (!oneOf(CATEGORIES, category) || !oneOf(TONES, tone))
        bad(
          `stateTones maps a status category (${CATEGORIES.join(", ")}) to one of ${TONES.join(", ")}`,
        );
    out["stateTones"] = { ...DEFAULTS.stateTones, ...given };
  }
  const buttons = input["clientButtons"];
  if (buttons !== undefined) {
    if (!Array.isArray(buttons) || !buttons.every((b) => oneOf(CLIENT_BUTTONS, b)))
      bad(`clientButtons is a list of: ${CLIENT_BUTTONS.join(", ")}`);
    out["clientButtons"] = buttons;
  }
  return {
    ...(out as Omit<Configuration, "destinations" | "site" | "flavor">),
    destinations,
    site,
    flavor:
      flavor === "auto"
        ? new URL(site).hostname.endsWith(".atlassian.net")
          ? "cloud"
          : "datacenter"
        : (flavor as "cloud" | "datacenter"),
  };
}
