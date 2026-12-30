const KINDS = ["sqlite", "postgres", "mysql"] as const;
export type Kind = (typeof KINDS)[number];
const SSL_MODES = ["default", "require", "disable"] as const;
type SslMode = (typeof SSL_MODES)[number];

/** One database the model may look at: a SQLite file, or a Postgres/MySQL server reached through its command-line client. */
/** A name, host or database matching this is production (the same text as in the other plugins). */
export const PRODUCTION =
  /(?<!(?:^|[^a-z])non[-_]?)prod(uction)?|^live|(^|[^a-z])(prd|live)([^a-z]|$)/iu;

export interface Connection {
  readonly id: string;
  readonly kind: Kind;
  /** SQLite: the database file, absolute or relative to the workspace. */
  readonly path: string;
  readonly host: string;
  readonly port: number | undefined;
  readonly database: string;
  readonly user: string;
  /** A file holding only the password (absolute or `~/`); empty means the client's own lookup (.pgpass, .my.cnf). */
  readonly passwordFile: string;
  /** Whether the password is the secret entered in Settings for this connection (it wins over passwordFile). */
  readonly passwordSecret: boolean;
  /** Refuses db.execute for this connection. */
  readonly readOnly: boolean;
  readonly ssl: SslMode;
}

/** Package settings (Settings → Plugins → Package settings); every field is optional. */
export interface Configuration {
  readonly connections: readonly Connection[];
  /** The connection a call uses when it names none; empty means the only one, else the call must name it. */
  readonly defaultConnection: string;
  /** Rows a result page holds when the call gives no pageSize. */
  readonly rows: number;
  /** Characters of one cell kept; the rest is cut with an ellipsis. */
  readonly cellChars: number;
  /** Characters of a whole result kept; rows past the budget are left for the next page. */
  readonly outputChars: number;
  /** Seconds a statement may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Bytes the Postgres/MySQL client may print before the call stops reading. */
  readonly maxOutputBytes: number;
  /** How a database NULL is written in a result. */
  readonly nullText: string;
  /** Tables listed in the panel. */
  readonly tablesShown: number;
  /** Rows of a table's preview in the panel. */
  readonly previewRows: number;
  /** Rows of a query's result in the panel. */
  readonly panelRows: number;
  /** Program for Postgres (default `psql`, found on PATH and the usual install folders). */
  readonly psql: string;
  /** Program for MySQL (default `mysql`). */
  readonly mysql: string;
}

export const DEFAULTS: Configuration = {
  connections: [],
  defaultConnection: "",
  rows: 50,
  cellChars: 120,
  outputChars: 12000,
  timeoutSeconds: 30,
  maxOutputBytes: 2_000_000,
  nullText: "NULL",
  tablesShown: 25,
  previewRows: 5,
  panelRows: 10,
  psql: "psql",
  mysql: "mysql",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  rows: [1, 200],
  cellChars: [10, 300],
  outputChars: [1000, 40000],
  timeoutSeconds: [1, 600],
  maxOutputBytes: [10_000, 50_000_000],
  tablesShown: [1, 60],
  previewRows: [1, 20],
  panelRows: [1, 30],
};
const KNOWN = [
  ...Object.keys(RANGES),
  "connections",
  "defaultConnection",
  "nullText",
  "psql",
  "mysql",
];
const CONNECTION_KEYS = [
  "id",
  "kind",
  "path",
  "host",
  "port",
  "database",
  "user",
  "passwordFile",
  "passwordSecret",
  "readOnly",
  "ssl",
];

const fail = (why: string) => new Error(`Invalid database configuration: ${why}`);
const object = (value: unknown, what: string): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw fail(what);
  return value as Record<string, unknown>;
};
function text(input: Record<string, unknown>, key: string, pattern: RegExp, hint: string): string {
  const given = input[key];
  if (given === undefined) return "";
  if (typeof given !== "string" || given.includes("\0") || (given !== "" && !pattern.test(given)))
    throw fail(`${key} ${hint}`);
  return given;
}
const PROGRAM = /^\S{1,1024}$/u;

function connection(value: unknown): Connection {
  const input = object(value, "each connection must be an object");
  for (const key of Object.keys(input))
    if (!CONNECTION_KEYS.includes(key)) throw fail(`unknown ${key} in a connection`);
  const id = text(input, "id", /^[A-Za-z0-9_.-]{1,40}$/u, "must be 1-40 letters, digits, _ . or -");
  if (id === "") throw fail("each connection needs an id");
  const kind = input["kind"];
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind))
    throw fail(`${id}: kind is one of ${KINDS.join(", ")}`);
  const path = text(input, "path", /^.{1,1024}$/su, "must be a file path");
  if (kind === "sqlite" && path === "") throw fail(`${id}: a sqlite connection needs a path`);
  const port = input["port"];
  if (
    port !== undefined &&
    (typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535)
  )
    throw fail(`${id}: port must be a whole number from 1 to 65535`);
  const passwordFile = text(
    input,
    "passwordFile",
    /^(\/|~\/).{1,1000}$/su,
    "must be an absolute path or start with ~/",
  );
  const passwordSecret = input["passwordSecret"];
  if (passwordSecret !== undefined && typeof passwordSecret !== "boolean")
    throw fail(`${id}: passwordSecret must be true or false`);
  const readOnly = input["readOnly"];
  if (readOnly !== undefined && typeof readOnly !== "boolean")
    throw fail(`${id}: readOnly must be true or false`);
  const ssl = input["ssl"] ?? "default";
  if (typeof ssl !== "string" || !(SSL_MODES as readonly string[]).includes(ssl))
    throw fail(`${id}: ssl is one of ${SSL_MODES.join(", ")}`);
  return {
    id,
    kind: kind as Kind,
    path,
    host: text(
      input,
      "host",
      /^[A-Za-z0-9_./:-]{1,255}$/u,
      "must be a host name, address or socket folder",
    ),
    port,
    database: text(input, "database", /^[A-Za-z0-9_$.-]{1,128}$/u, "must be a plain database name"),
    user: text(input, "user", /^[A-Za-z0-9_.@$-]{1,128}$/u, "must be a plain user name"),
    passwordFile,
    passwordSecret: passwordSecret === true,
    readOnly: readOnly === true,
    ssl: ssl as SslMode,
  };
}

function parseConnections(typed: string): unknown {
  if (typed.trim() === "") return [];
  try {
    return JSON.parse(typed);
  } catch {
    throw fail("connections must be a JSON list such as [{...}]");
  }
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  const input = object(value, "expected an object");
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  const nullText = input["nullText"];
  if (nullText !== undefined) {
    if (typeof nullText !== "string" || nullText.length > 16)
      throw fail("nullText must be short text");
    out.nullText = nullText;
  }
  for (const key of ["psql", "mysql"] as const) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.includes("\0") || !PROGRAM.test(given))
      throw fail(`${key} must be a program name or path`);
    out[key] = given;
  }
  // The settings form holds the connections as one line of JSON text; a profile file may hold the list itself.
  const given = input["connections"];
  const list = typeof given === "string" ? parseConnections(given) : given;
  if (list !== undefined) {
    if (!Array.isArray(list) || list.length > 32)
      throw fail("connections must be a list of up to 32");
    const connections = list.map(connection);
    const ids = new Set(connections.map((entry) => entry.id));
    if (ids.size !== connections.length) throw fail("connection ids must be unique");
    out.connections = connections;
  }
  const chosen = input["defaultConnection"];
  if (chosen !== undefined) {
    if (typeof chosen !== "string") throw fail("defaultConnection must be a connection id");
    if (chosen !== "" && !out.connections.some((entry) => entry.id === chosen))
      throw fail(`defaultConnection ${chosen} is not one of the connections`);
    out.defaultConnection = chosen;
  }
  return out;
}

const SETUP =
  'No database is connected. Add one under Settings → Plugins → Package settings, for example {"connections":[{"id":"app","kind":"sqlite","path":"data/app.db"}]} (Postgres and MySQL need host, database and user; enter the password under Settings → Plugins → Package secrets and set passwordSecret, or name a file in passwordFile).';

/** The connection a call names, else the default, else the only one. */
export function pick(config: Configuration, wanted: string | undefined): Connection {
  const { connections } = config;
  if (connections.length === 0) throw new DbError(SETUP);
  const id = wanted ?? (config.defaultConnection || undefined);
  if (id === undefined) {
    const [only] = connections;
    if (connections.length === 1 && only) return only;
    throw new DbError(`Name a connection: ${connections.map((entry) => entry.id).join(", ")}.`);
  }
  const found = connections.find((entry) => entry.id === id);
  if (!found)
    throw new DbError(
      `No connection "${id}". Known: ${connections.map((entry) => entry.id).join(", ")}.`,
    );
  return found;
}

/** A refusal or failure with a message for the model; `effects` says whether a change may have landed. */
export class DbError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}
