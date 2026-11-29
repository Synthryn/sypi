import { isPluginHostId } from "sypi/sdk/host";
import { PROVIDERS, type ProviderId } from "./models.ts";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
export interface Pinned {
  readonly provider: ProviderId;
  readonly name: string;
  /** The provider's id when the name is not enough: Vercel project id, Netlify site id. */
  readonly id: string;
  /** Vercel team id, Cloudflare account id. */
  readonly team: string;
}

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** Deployments listed per project. The host cuts a response at 4 KiB, so more than a few may not fit. */
  readonly limit: number;
  /** Log lines kept from the end. */
  readonly logLines: number;
  /** Seconds an API request may take. */
  readonly timeoutSeconds: number;
  /** Seconds a provider CLI may run (Fly deploys). */
  readonly cliTimeoutSeconds: number;
  /** Cloudflare account id; empty means the account the token sees (when it sees one). */
  readonly cloudflareAccount: string;
  /** The Fly CLI: a name looked up on PATH, or a path. */
  readonly flyCommand: string;
  /** Projects named here besides those found in the workspace. */
  readonly projects: readonly Pinned[];
  /** Characters of a commit message shown in the panel. */
  readonly messageChars: number;
}

export const SETUP =
  "No network destination covers this API. Run the palette action “Connect an HTTP API” with the provider's API address " +
  "(https://api.vercel.com, https://api.netlify.com, https://api.fly.io or https://api.cloudflare.com/client/v4) and an API token " +
  "(Bearer scheme), once per provider. Reading needs GET; promote, rollback and redeploy need POST.";

const DEFAULTS: Omit<Configuration, "destinations"> = {
  limit: 5,
  logLines: 100,
  timeoutSeconds: 30,
  cliTimeoutSeconds: 300,
  cloudflareAccount: "",
  flyCommand: "fly",
  projects: [],
  messageChars: 48,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 10],
  logLines: [10, 200],
  timeoutSeconds: [1, 110],
  cliTimeoutSeconds: [10, 900],
  messageChars: [10, 120],
};
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const KNOWN = [
  "destinations",
  "cloudflareAccount",
  "flyCommand",
  "projects",
  ...Object.keys(RANGES),
];
const IDENT = /^[A-Za-z0-9._@/-]{1,100}$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid deploy configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);

function destination(entry: unknown): Destination {
  const item = record(entry, "a destination must be an object");
  const { destinationId, destinationRevision, method, url } = item;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad("a destination needs destinationId and destinationRevision");
  if (typeof method !== "string" || !METHODS.includes(method))
    bad("a destination method is unknown");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    bad("a destination url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: method as Destination["method"],
    url: String(url),
  };
}

function pinned(entry: unknown): Pinned {
  const item = record(entry, "a project must be an object");
  for (const key of Object.keys(item))
    if (!["provider", "name", "id", "team"].includes(key)) bad(`a project has unknown ${key}`);
  const { provider, name } = item;
  if (!PROVIDERS.includes(provider as ProviderId))
    bad(`a project's provider is one of ${PROVIDERS.join(", ")}`);
  const field = (key: string, required: boolean): string => {
    const given = item[key];
    if (given === undefined && !required) return "";
    if (typeof given !== "string" || !IDENT.test(given))
      return bad(`a project's ${key} must be a short identifier`);
    return given;
  };
  if (typeof name !== "string") bad("a project needs a name");
  return {
    provider: provider as ProviderId,
    name: field("name", true),
    id: field("id", false),
    team: field("team", false),
  };
}

/** The settings object, or the defaults while nothing is set. */
export function configuration(value: unknown): Configuration {
  const input = value === null || value === undefined ? {} : record(value, "expected an object");
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 32) bad("destinations must be a list");
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  const account = input["cloudflareAccount"];
  if (account !== undefined) {
    if (typeof account !== "string" || !/^[A-Za-z0-9]{0,64}$/u.test(account))
      bad("cloudflareAccount must be an account id");
    out["cloudflareAccount"] = account;
  }
  const fly = input["flyCommand"];
  if (fly !== undefined) {
    if (typeof fly !== "string" || fly === "" || fly.length > 300 || /\p{Cc}/u.test(fly))
      bad("flyCommand must be a program name or path");
    out["flyCommand"] = fly;
  }
  const projects = input["projects"];
  if (projects !== undefined) {
    if (!Array.isArray(projects) || projects.length > 16)
      bad("projects must be a list of at most 16");
    out["projects"] = (projects as unknown[]).map(pinned);
  }
  return {
    ...(out as Omit<Configuration, "destinations">),
    destinations: (listed as unknown[]).map(destination),
  };
}
