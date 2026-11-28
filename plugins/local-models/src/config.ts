import { isPluginHostId } from "sypi/sdk/host";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];

/** A consented address: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: Method;
  readonly url: string;
}

export const SORTS = ["name", "size", "modified"] as const;
export type Sort = (typeof SORTS)[number];
export const UNITS = ["decimal", "binary"] as const;
export type Units = (typeof UNITS)[number];

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** An Ollama-compatible server's base address (loopback only); empty turns it off. */
  readonly ollamaUrl: string;
  /** An OpenAI-compatible server's base address, such as http://localhost:1234/v1/ (loopback only); empty turns it off. */
  readonly openaiUrl: string;
  /** Seconds a quick request (list, running, details, remove) may take. */
  readonly timeoutSeconds: number;
  /** Seconds the status line waits for the server before it hides. */
  readonly statusTimeoutSeconds: number;
  /** Seconds one pull call may download before it stops and asks to be run again to resume. */
  readonly pullTimeoutSeconds: number;
  /** Seconds between the lines a running pull adds to the Jobs tray. */
  readonly progressSeconds: number;
  /** Whether the Jobs tray shows a pull. */
  readonly hostJobs: boolean;
  /** Whether a listing asks the server for the context length of models that do not say it. */
  readonly probeContext: boolean;
  /** Models asked about at most in one listing. */
  readonly probeLimit: number;
  readonly sortBy: Sort;
  readonly sizeUnits: Units;
  readonly tableRows: number;
  /** Whether the status line names the running model. */
  readonly statusSegment: boolean;
  /** Whether the status line adds the memory the running model uses. */
  readonly statusMemory: boolean;
  /** What the status line says while no model is loaded; empty hides it. */
  readonly statusIdle: string;
  /** The User-Agent header sent; empty sends none. */
  readonly userAgent: string;
}

export const SETUP =
  "No local model server is connected. Run the palette action “Connect an HTTP API” with the address of the " +
  'server (for Ollama http://localhost:11434), or list consented destinations under "destinations" in the ' +
  "package settings.";

const DEFAULTS: Omit<Configuration, "destinations"> = {
  ollamaUrl: "http://localhost:11434/",
  openaiUrl: "",
  timeoutSeconds: 15,
  statusTimeoutSeconds: 3,
  pullTimeoutSeconds: 900,
  progressSeconds: 10,
  hostJobs: true,
  probeContext: true,
  probeLimit: 8,
  sortBy: "name",
  sizeUnits: "decimal",
  tableRows: 20,
  statusSegment: true,
  statusMemory: true,
  statusIdle: "",
  userAgent: "sypi-local-models",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  timeoutSeconds: [1, 110],
  statusTimeoutSeconds: [1, 10],
  pullTimeoutSeconds: [10, 1700],
  progressSeconds: [1, 120],
  probeLimit: [0, 16],
  tableRows: [1, 64],
};
const FLAGS = ["hostJobs", "probeContext", "statusSegment", "statusMemory"];
const KNOWN = [
  "destinations",
  "ollamaUrl",
  "openaiUrl",
  "sortBy",
  "sizeUnits",
  "statusIdle",
  "userAgent",
  ...FLAGS,
  ...Object.keys(RANGES),
];
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/iu;

const bad = (what: string): never => {
  throw new Error(`Invalid local-models configuration: ${what}`);
};

/** A server address kept with a trailing slash so request paths join onto it. */
function address(key: string, value: unknown): string {
  if (typeof value !== "string") return bad(`${key} must be text`);
  if (value === "") return "";
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    !url ||
    !/^https?:$/u.test(url.protocol) ||
    !LOOPBACK.test(url.hostname) ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    return bad(`${key} must be an http(s) address on this machine (localhost or 127.0.0.1)`);
  return `${url.href.replace(/\/+$/u, "")}/`;
}

/** The settings object, or the defaults with no destinations while the package is not connected. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return { ...DEFAULTS, destinations: [] };
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") bad(`${key} must be true or false`);
    out[key] = input[key];
  }
  for (const [key, allowed] of [
    ["sortBy", SORTS],
    ["sizeUnits", UNITS],
  ] as const) {
    if (input[key] === undefined) continue;
    if (!(allowed as readonly unknown[]).includes(input[key]))
      bad(`${key} must be one of ${allowed.join(", ")}`);
    out[key] = input[key];
  }
  for (const key of ["ollamaUrl", "openaiUrl"])
    if (input[key] !== undefined) out[key] = address(key, input[key]);
  const idle = input["statusIdle"];
  if (idle !== undefined) {
    if (typeof idle !== "string" || idle.length > 60 || /\p{Cc}/u.test(idle))
      bad("statusIdle must be short single-line text");
    out["statusIdle"] = idle;
  }
  const agent = input["userAgent"];
  if (agent !== undefined) {
    if (typeof agent !== "string" || agent.length > 100 || /[\r\n]/u.test(agent))
      bad("userAgent must be short single-line text");
    out["userAgent"] = agent;
  }
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 32) bad("destinations must be a list");
  const destinations = (listed as unknown[]).map((entry): Destination => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return bad("a destination must be an object");
    const { destinationId, destinationRevision, method, url } = entry as Record<string, unknown>;
    if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
      return bad("a destination needs destinationId and destinationRevision");
    if (!METHODS.some((known) => known === method)) return bad("a destination method is unknown");
    if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
      return bad("a destination url must be an http(s) URL");
    return { destinationId, destinationRevision, method: method as Method, url };
  });
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
