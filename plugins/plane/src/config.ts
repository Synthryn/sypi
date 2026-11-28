import { isPluginHostId } from "sypi/sdk/host";

export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
}
/** A write destination: a folder prefix (or an exact URL) the plugin may POST or PATCH under. */
export interface WriteDestination extends Destination {
  readonly url: string;
  readonly method: "POST" | "PATCH";
}
export const GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled"] as const;
export type Group = (typeof GROUPS)[number];

/** Package settings: the connection (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  /** Server root, e.g. https://plane.example.org (no path, no trailing slash). */
  readonly baseUrl: string;
  readonly workspace: string;
  readonly read: Destination;
  readonly writes: readonly WriteDestination[];
  /** Project (identifier or name) used when a call names none; empty means every project. */
  readonly project: string;
  /** Rows a list returns when the call gives no limit. */
  readonly limit: number;
  /** Work items fetched per page while a filtered list scans for matches. */
  readonly perPage: number;
  /** Pages scanned per project while filtering. */
  readonly scanPages: number;
  /** State groups that count as open in the panel, in the order the panel lists them. */
  readonly openGroups: readonly string[];
  /** Projects the panel scans for your items. */
  readonly panelProjects: number;
  /** Items listed under each state in the panel. */
  readonly panelItems: number;
  /** Comments an item view returns. */
  readonly commentsShown: number;
  /** Characters of an item's description kept. */
  readonly descriptionChars: number;
  /** Whether the linked item is noted to the model on each request. */
  readonly linkInPrompt: boolean;
  /** Whether the linked item shows in the status line. */
  readonly statusSegment: boolean;
  /** Status line text: {identifier}, {state}, {title}. */
  readonly segmentFormat: string;
  /** Colour a new state gets when the call names none, by group. */
  readonly stateColors: Readonly<Record<Group, string>>;
}

export const SETUP =
  "Plane is not connected. Run the palette action “Connect a work tracker” (server, workspace slug, API key), " +
  "or set the package settings {baseUrl, workspace, read, writes} under Plugins → Review package settings.";

const DEFAULTS = {
  project: "",
  limit: 10,
  perPage: 50,
  scanPages: 2,
  openGroups: ["started", "unstarted", "backlog"],
  panelProjects: 6,
  panelItems: 5,
  commentsShown: 5,
  descriptionChars: 1500,
  linkInPrompt: true,
  statusSegment: true,
  segmentFormat: "{identifier} · {state}",
  stateColors: {
    backlog: "#60646C",
    unstarted: "#3A3A3A",
    started: "#F59E0B",
    completed: "#16A34A",
    cancelled: "#DC2626",
  },
} as const;
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 20],
  perPage: [10, 100],
  scanPages: [1, 5],
  panelProjects: [1, 20],
  panelItems: [1, 10],
  commentsShown: [0, 10],
  descriptionChars: [100, 4000],
};
const FLAGS = ["linkInPrompt", "statusSegment"] as const;
const KNOWN = [
  "baseUrl",
  "workspace",
  "read",
  "writes",
  "project",
  "openGroups",
  "segmentFormat",
  "stateColors",
  ...Object.keys(RANGES),
  ...FLAGS,
];

const bad = (what: string): never => {
  throw new Error(`Invalid Plane configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);
function destination(value: unknown, what: string): Destination {
  const entry = record(value, what);
  const { destinationId, destinationRevision } = entry;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad(`${what} needs destinationId and destinationRevision`);
  return { destinationId: String(destinationId), destinationRevision: String(destinationRevision) };
}

/** Returns null when the package has not been connected yet. */
export function configuration(value: unknown): Configuration | null {
  if (value === null || value === undefined) return null;
  const input = record(value, "expected an object");
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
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
  const baseUrl = url.href.replace(/\/+$/u, "");
  const workspace = input["workspace"];
  if (typeof workspace !== "string" || !/^[A-Za-z0-9._-]{1,100}$/u.test(workspace))
    bad("workspace must be the workspace slug");
  const writes = input["writes"] ?? [];
  if (!Array.isArray(writes) || writes.length > 16) bad("writes must be a list");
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
  const project = input["project"];
  if (project !== undefined) {
    if (typeof project !== "string" || project.length > 128) bad("project must be text");
    out["project"] = project;
  }
  const segment = input["segmentFormat"];
  if (segment !== undefined) {
    if (typeof segment !== "string" || segment.length > 100)
      bad("segmentFormat must be short text");
    out["segmentFormat"] = segment;
  }
  const groups = input["openGroups"];
  if (groups !== undefined) {
    if (
      !Array.isArray(groups) ||
      groups.length > 8 ||
      groups.some((group) => typeof group !== "string" || !/^[a-z_]{1,32}$/u.test(group))
    )
      bad("openGroups must be a list of state group names");
    out["openGroups"] = groups;
  }
  const colors = input["stateColors"];
  if (colors !== undefined) {
    const given = record(colors, "stateColors must be an object");
    for (const [group, color] of Object.entries(given))
      if (
        !(GROUPS as readonly string[]).includes(group) ||
        !/^#[0-9A-Fa-f]{6}$/u.test(String(color))
      )
        bad("stateColors maps a state group to a #RRGGBB colour");
    out["stateColors"] = { ...DEFAULTS.stateColors, ...given };
  }
  return {
    ...(out as unknown as Configuration),
    baseUrl,
    workspace: String(workspace),
    read: destination(input["read"], "read"),
    writes: (writes as unknown[]).map((entry) => {
      const target = record(entry, "write destination");
      const written = target["url"];
      const method = target["method"];
      if (typeof written !== "string" || !written.startsWith(`${baseUrl}/api/v1/`))
        bad(`write destination url must be under ${baseUrl}/api/v1/`);
      if (method !== "POST" && method !== "PATCH") bad("write destination method is POST or PATCH");
      return {
        ...destination(target, "write destination"),
        url: String(written),
        method,
      } as WriteDestination;
    }),
  };
}
