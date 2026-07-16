/**
 * jardopi-mysql/import — parse external connection sources into the registry.
 *
 * Pure: no fs, no network, no keyring. Filesystem existence is injected as an
 * `exists` predicate so `resolveKeyFile`/`mergeImport` stay testable, exactly as
 * `gate.ts` keeps the parser at its edge. Two sources are supported, both owned
 * as ONE known format each (L7: no runtime XML/JDBC dependency):
 *
 *  - MySQL Workbench `connections.xml` (GRT format): `db.mgmt.Connection`
 *    entries, each with a `name` and a `parameterValues` dict.
 *  - JDBC key=value / JSON (an AWS-style secret): `url` of the shape
 *    `jdbc:mysql://host:port/schema`, plus name/username/password.
 *
 * Passwords are handled by the caller (stored in the keyring, never returned to
 * disk); `ImportedConnection.password` is transient and never written to config.
 */
import { basename, join } from "node:path";
import { Type } from "typebox";
import type { Static } from "typebox";
import { Value } from "typebox/value";
import { ConnectionSchema } from "./config.ts";
import type { Config, Connection } from "./config.ts";

const ImportedSshSchema = Type.Object({
  host: Type.String({ minLength: 1 }),
  user: Type.Optional(Type.String({ minLength: 1 })),
  keyFile: Type.Optional(Type.String({ minLength: 1 })),
});

/**
 * A parsed connection candidate, before it becomes a {@link Connection}. `schema`
 * may be empty here (Workbench connections often have no default schema); the
 * merge step imports an empty schema as a schema-less connection rather than
 * refusing it. `password` is only ever set from a JDBC source and is never
 * written to config.
 */
const ImportedConnectionSchema = Type.Object({
  name: Type.String({ minLength: 1 }),
  host: Type.String({ minLength: 1 }),
  port: Type.Integer({ minimum: 1, maximum: 65535 }),
  user: Type.String({ minLength: 1 }),
  schema: Type.String(),
  ssh: Type.Optional(ImportedSshSchema),
  password: Type.Optional(Type.String()),
});

export type ImportedConnection = Static<typeof ImportedConnectionSchema>;

/** Outcome of merging parsed connections into a config. `config` is the new
 * config to write; the rest is a report for the user. Pure — no I/O. */
export interface ImportReport {
  readonly config: Config;
  readonly added: readonly string[];
  readonly skippedDuplicate: readonly string[];
  readonly skippedInvalid: readonly { readonly name: string; readonly reason: string }[];
}

// --- Workbench XML ---------------------------------------------------------

/** Decode the five predefined XML entities plus numeric character references. */
function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (all, digits: string) => {
      const code = Number(digits);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/&amp;/g, "&");
}

/** First `<value ... key="KEY">CONTENT</value>` in `block`, decoded and trimmed.
 * Case-sensitive on the key: Workbench writes `hostName`/`userName`/`sshKeyFile`
 * with exact case, and a loose match could confuse `name` with `hostName`. */
function xmlField(block: string, key: string): string | undefined {
  const re = new RegExp(`<value\\b[^>]*\\bkey="${key}">([\\s\\S]*?)</value>`);
  const match = re.exec(block);
  const raw = match?.[1];
  return raw === undefined ? undefined : decodeXml(raw).trim();
}

/**
 * Parse a MySQL Workbench `connections.xml`. Returns one entry per
 * `db.mgmt.Connection`; incomplete entries (missing name/host/user) are dropped
 * rather than half-imported. Never throws on malformed input — an unrecognised
 * file simply yields no connections.
 *
 * Passwords are always absent in Workbench XML, so none is read.
 */
export function parseWorkbenchXml(xml: string): ImportedConnection[] {
  // Each connection is a sibling in a GRT list; the struct-name marker reliably
  // delimits them, so a block is the text from one marker to the next. The block
  // trails into the following connection's opening tag, but that fragment holds
  // no `key="..."` fields, so per-block extraction never leaks across. The
  // leading `\s` avoids matching the list element's `content-struct-name`.
  const marker = /\sstruct-name="db\.mgmt\.Connection"/g;
  const starts = [...xml.matchAll(marker)].map((match) => match.index);

  const out: ImportedConnection[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    if (start === undefined) continue;
    const block = xml.slice(start, starts[i + 1] ?? xml.length);

    const name = xmlField(block, "name");
    const host = xmlField(block, "hostName");
    const user = xmlField(block, "userName");
    const portStr = xmlField(block, "port");
    const port = portStr !== undefined && /^\d+$/.test(portStr) ? Number(portStr) : 3306;
    const schema = xmlField(block, "schema") ?? "";

    const sshHost = xmlField(block, "sshHost");
    const sshUser = xmlField(block, "sshUserName");
    const sshKeyFile = xmlField(block, "sshKeyFile");

    const candidate: Record<string, unknown> = { name, host, port, user, schema };
    if (sshHost !== undefined && sshHost !== "") {
      candidate["ssh"] = {
        host: sshHost,
        ...(sshUser !== undefined && sshUser !== "" ? { user: sshUser } : {}),
        ...(sshKeyFile !== undefined && sshKeyFile !== "" ? { keyFile: sshKeyFile } : {}),
      };
    }
    if (Value.Check(ImportedConnectionSchema, candidate)) out.push(candidate);
  }
  return out;
}

// --- JDBC key=value / JSON -------------------------------------------------

/** Parse `jdbc:mysql://host[:port]/[schema][?params]`, or undefined if it is not
 * a plain mysql JDBC URL. Query params are dropped; a missing port defaults to
 * 3306; credentials embedded as `user:pass@host` are stripped from the host. */
export function parseJdbcUrl(
  url: string,
): { host: string; port: number; schema: string } | undefined {
  const match = /^jdbc:mysql:\/\/([^/?]+)(?:\/([^?]*))?/i.exec(url.trim());
  const authorityPart = match?.[1];
  if (authorityPart === undefined) return undefined;
  let authority = authorityPart;
  const at = authority.lastIndexOf("@");
  if (at !== -1) authority = authority.slice(at + 1);

  let host = authority;
  let port = 3306;
  const colon = authority.lastIndexOf(":");
  if (colon !== -1) {
    const portStr = authority.slice(colon + 1);
    if (/^\d+$/.test(portStr)) {
      host = authority.slice(0, colon);
      port = Number(portStr);
    }
  }
  if (host === "") return undefined;
  return { host, port, schema: (match?.[2] ?? "").trim() };
}

/** Build an ImportedConnection from a key→value map (`url` required). */
function fromKeyValues(kv: Record<string, string>): ImportedConnection | undefined {
  const url = kv["url"];
  if (url === undefined || url === "") return undefined;
  const parsed = parseJdbcUrl(url);
  if (parsed === undefined) return undefined;

  const user = kv["username"] ?? kv["user"] ?? "";
  const password = kv["password"];
  const candidate: Record<string, unknown> = {
    // A name is expected; fall back to schema, then host, so data is not lost.
    name: kv["name"] ?? (parsed.schema !== "" ? parsed.schema : parsed.host),
    host: parsed.host,
    port: parsed.port,
    user,
    schema: parsed.schema,
    ...(password !== undefined && password !== "" ? { password } : {}),
  };
  return Value.Check(ImportedConnectionSchema, candidate) ? candidate : undefined;
}

/** Split `key=value` (or `key<TAB>value`) lines into a map. `#` comments and
 * blank lines are ignored; the value keeps everything after the first
 * separator, so a JDBC URL's own `:` and `?a=b` survive intact. */
function parseKeyValueLines(text: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    const tab = rawLine.indexOf("\t");
    const at = eq !== -1 ? eq : tab;
    if (at === -1) continue;
    const source = eq !== -1 ? line : rawLine;
    const key = source.slice(0, at).trim();
    const value = source.slice(at + 1).trim();
    if (key !== "") kv[key] = value;
  }
  return kv;
}

/** Coerce a parsed-JSON value into a string map (numbers/booleans stringified). */
function jsonToKeyValues(value: unknown): Record<string, string> {
  const kv: Record<string, string> = {};
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "string") kv[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") kv[k] = String(v);
    }
  }
  return kv;
}

/**
 * Parse JDBC connection info pasted as `key=value` lines or JSON (one object or
 * an array of objects — an AWS secret). Throws only when text that looks like
 * JSON fails to parse; otherwise returns whatever valid connections it could
 * recover (a candidate with no username has no usable shape and is dropped).
 */
export function parseJdbcText(text: string): ImportedConnection[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`could not parse pasted JSON: ${message}`, { cause: error });
    }
    const objects = Array.isArray(parsed) ? parsed : [parsed];
    return objects
      .map((o) => fromKeyValues(jsonToKeyValues(o)))
      .filter((c): c is ImportedConnection => c !== undefined);
  }

  const one = fromKeyValues(parseKeyValueLines(trimmed));
  return one === undefined ? [] : [one];
}

// --- keyDir resolution + merge ---------------------------------------------

/**
 * Resolve an SSH key path against the configured key directory: keep the
 * original if it exists; otherwise, if `<keyDir>/<basename>` exists, use that;
 * otherwise keep the original unchanged. `exists` is injected so this stays a
 * pure function.
 */
export function resolveKeyFile(
  keyFile: string,
  keyDir: string | undefined,
  exists: (path: string) => boolean,
): string {
  if (exists(keyFile)) return keyFile;
  if (keyDir === undefined || keyDir === "") return keyFile;
  const candidate = join(keyDir, basename(keyFile));
  return exists(candidate) ? candidate : keyFile;
}

/** Turn a parsed candidate into a validated {@link Connection}, applying the
 * keyDir fallback to its SSH key. An empty schema is imported as a schema-less
 * connection (the `schema` field is omitted), not refused. Returns an error
 * string only for a genuinely invalid candidate. Never carries the password. */
function toConnection(
  imported: ImportedConnection,
  keyDir: string | undefined,
  exists: (path: string) => boolean,
): Connection | { readonly error: string } {
  const base: Record<string, unknown> = {
    host: imported.host,
    port: imported.port,
    user: imported.user,
    // Empty means "no default schema" — omit it rather than store "".
    ...(imported.schema !== "" ? { schema: imported.schema } : {}),
  };

  let conn: Record<string, unknown> = base;
  if (imported.ssh !== undefined) {
    const keyFile =
      imported.ssh.keyFile !== undefined
        ? resolveKeyFile(imported.ssh.keyFile, keyDir, exists)
        : undefined;
    conn = {
      ...base,
      ssh: {
        host: imported.ssh.host,
        ...(imported.ssh.user !== undefined ? { user: imported.ssh.user } : {}),
        ...(keyFile !== undefined ? { keyFile } : {}),
      },
    };
  }

  if (!Value.Check(ConnectionSchema, conn)) {
    const first = [...Value.Errors(ConnectionSchema, conn)][0];
    return { error: first?.message ?? "invalid connection" };
  }
  return conn;
}

/**
 * Merge parsed connections into `config`, skipping any whose name already
 * exists (duplicates by name, including duplicates within the same import) and
 * any that fail validation. Pure: returns the new config plus a report; the
 * caller writes it and stores passwords separately.
 */
export function mergeImport(
  config: Config,
  imported: readonly ImportedConnection[],
  keyDir: string | undefined,
  exists: (path: string) => boolean,
): ImportReport {
  const connections: Record<string, Connection> = { ...config.connections };
  const added: string[] = [];
  const skippedDuplicate: string[] = [];
  const skippedInvalid: { name: string; reason: string }[] = [];

  for (const candidate of imported) {
    if (connections[candidate.name] !== undefined) {
      skippedDuplicate.push(candidate.name);
      continue;
    }
    const conn = toConnection(candidate, keyDir, exists);
    if ("error" in conn) {
      skippedInvalid.push({ name: candidate.name, reason: conn.error });
      continue;
    }
    connections[candidate.name] = conn;
    added.push(candidate.name);
  }

  return { config: { ...config, connections }, added, skippedDuplicate, skippedInvalid };
}
