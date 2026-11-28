import { isPluginHostId } from "sypi/sdk/host";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: Method;
  readonly url: string;
}

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The GraphQL endpoint; empty means the address of the first POST destination. */
  readonly endpoint: string;
  /** A schema file (SDL or introspection JSON) or a folder of .graphql files in the workspace; empty looks for schema files. */
  readonly schemaFile: string;
  /** Whether the panel asks before running a query (a mutation always asks). */
  readonly confirmQueries: boolean;
  /** Minutes an introspected schema is reused from the data folder; 0 introspects every time. */
  readonly cacheMinutes: number;
  /** Whether introspection asks for descriptions (a smaller answer without). */
  readonly descriptions: boolean;
  readonly timeoutSeconds: number;
  /** The User-Agent header sent; empty sends none. */
  readonly userAgent: string;
  /** Characters of a result a tool returns and the panel shows. */
  readonly resultChars: number;
  /** Rows of the table drawn for a list result. */
  readonly tableRows: number;
  /** Columns of that table. */
  readonly tableColumns: number;
  /** Types listed at once in the schema explorer. */
  readonly typesShown: number;
  /** Fields listed at once for a type. */
  readonly fieldsShown: number;
  /** Characters of a description shown. */
  readonly descriptionChars: number;
  /** Queries kept in the history. */
  readonly historyKept: number;
  /** Queries listed in the panel. */
  readonly historyShown: number;
}

export const SETUP =
  "No GraphQL endpoint is connected. Run the palette action “Connect an HTTP API” with the address of the " +
  'endpoint (and a token if it needs one), or list a consented POST destination under "destinations" in the ' +
  'package settings. A schema file in the workspace ("schemaFile") needs no endpoint to explore and validate.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  endpoint: "",
  schemaFile: "",
  confirmQueries: false,
  cacheMinutes: 60,
  descriptions: true,
  timeoutSeconds: 30,
  userAgent: "sypi-graphql",
  resultChars: 4000,
  tableRows: 20,
  tableColumns: 6,
  typesShown: 14,
  fieldsShown: 14,
  descriptionChars: 300,
  historyKept: 20,
  historyShown: 8,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  cacheMinutes: [0, 10080],
  timeoutSeconds: [1, 110],
  resultChars: [200, 12000],
  tableRows: [1, 64],
  tableColumns: [1, 8],
  typesShown: [4, 32],
  fieldsShown: [4, 32],
  descriptionChars: [40, 2000],
  historyKept: [1, 50],
  historyShown: [1, 32],
};
const FLAGS = ["confirmQueries", "descriptions"];
const KNOWN = [
  "destinations",
  "endpoint",
  "schemaFile",
  "userAgent",
  ...FLAGS,
  ...Object.keys(RANGES),
];

const bad = (what: string): never => {
  throw new Error(`Invalid GraphQL configuration: ${what}`);
};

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
  const endpoint = input["endpoint"];
  if (endpoint !== undefined) {
    if (
      typeof endpoint !== "string" ||
      (endpoint !== "" && (!URL.canParse(endpoint) || !/^https?:\/\//iu.test(endpoint)))
    )
      bad("endpoint must be an http(s) URL");
    out["endpoint"] = endpoint;
  }
  const file = input["schemaFile"];
  if (file !== undefined) {
    if (typeof file !== "string" || file.length > 300 || /\p{Cc}/u.test(file))
      bad("schemaFile must be a workspace path");
    out["schemaFile"] = file;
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
