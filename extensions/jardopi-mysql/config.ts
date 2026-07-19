/**
 * jardopi-mysql/config — the connection registry and prod table allowlist.
 *
 * Lives at `~/.pi/agent/jardopi/mysql.json` (L3: never in a user's repo).
 * Passwords are NEVER stored here — they live in the credential store, keyed by
 * connection name. An invalid config refuses everything rather than falling back
 * to a permissive default.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { Static } from "typebox";
import { Value } from "typebox/value";
import { jardopiHome, stateDir } from "../../core/index.ts";
import type { Env, Policy } from "./gate.ts";

/**
 * SSH tunnel metadata, populated by the import flow (T-165) from a MySQL
 * Workbench export. It is NOT a secret — `keyFile` is a path on disk, never a
 * key — and it is NOT yet used by `db.ts`, which always connects directly: the
 * import flow records it (and resolves `keyFile` against the configured
 * `keyDir`) so the information is preserved for a future tunnelling path.
 */
const SshSchema = Type.Object({
  host: Type.String({ minLength: 1 }),
  user: Type.Optional(Type.String({ minLength: 1 })),
  keyFile: Type.Optional(Type.String({ minLength: 1 })),
});

export const ConnectionSchema = Type.Object({
  host: Type.String({ minLength: 1 }),
  port: Type.Integer({ minimum: 1, maximum: 65535 }),
  user: Type.String({ minLength: 1 }),
  /**
   * Default database. Optional: SSH-tunneled connections with no default schema
   * (server-side discovery) are the norm for some setups, so the connection is
   * made without a database selected and schemas are discovered at query time.
   * When absent, queries must name their database (schema-qualified), or the
   * target schema is added to `schemas` below.
   */
  schema: Type.Optional(Type.String({ minLength: 1 })),
  /**
   * Extra database qualifiers this connection may name, beyond `schema`.
   *
   * Queries here are normally written schema-qualified (`SELECT * FROM
   * orgtable.table`), and by default only the connection's own `schema` is
   * permitted — otherwise an allowlisted table name would reach the same-named
   * table in any other database on the host. Widen this only deliberately, and
   * never to reach another org.
   */
  schemas: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  /**
   * A deliberate "no default schema" choice (T-174). Distinguishes a connection
   * the user has chosen to keep schema-less from one that simply has not been
   * asked yet: when true, the first-use schema picker no longer prompts. Only
   * ever set when `schema` is absent — picking a real schema clears it.
   */
  noDefaultSchema: Type.Optional(Type.Boolean()),
  ssh: Type.Optional(SshSchema),
});

const ProdSchema = Type.Object({
  tables: Type.Array(Type.String({ minLength: 1 })),
  overrides: Type.Optional(
    Type.Record(
      Type.String(),
      Type.Object({
        add: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
        remove: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
      }),
    ),
  ),
});

const EnvPolicySchema = Type.Object({
  deny: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
});

export const ConfigSchema = Type.Object({
  connections: Type.Optional(Type.Record(Type.String(), ConnectionSchema)),
  prod: Type.Optional(ProdSchema),
  dev: Type.Optional(EnvPolicySchema),
  test: Type.Optional(EnvPolicySchema),
  /**
   * Directory holding SSH `.pem` keys. When an imported connection's stored
   * `ssh.keyFile` no longer exists, `<keyDir>/<basename>` is tried as a fallback
   * (T-165). Set via the /mysql board; never an env var.
   */
  keyDir: Type.Optional(Type.String({ minLength: 1 })),
  /**
   * Cost-budget threshold in estimated rows (T-248). When set to a positive
   * number, `op:'query'` runs a cheap `EXPLAIN` first and refuses a query whose
   * worst-case row estimate exceeds this budget — catching a full-table scan
   * before it runs — unless the call passes `acceptCost:true`. Absent or `0`
   * disables the gate entirely (the default: no pre-flight EXPLAIN, no change to
   * the query path). Tunable per install by hand in this file.
   */
  costBudgetRows: Type.Optional(Type.Integer({ minimum: 0 })),
});

export type Connection = Static<typeof ConnectionSchema>;
export type Config = Static<typeof ConfigSchema>;

/** Absolute path of the config file. */
export function configPath(): string {
  return join(jardopiHome(), "mysql.json");
}

/** Raised when the config exists but is unusable. Callers refuse on this. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * Read and validate the config. A missing file is an empty config (dev/test are
 * usable with only a connection entry). A malformed file throws — never
 * degrades into a permissive default.
 */
export function readConfig(): Config {
  let raw: string;
  try {
    raw = readFileSync(configPath(), "utf8");
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${configPath()} is not valid JSON: ${message}`);
  }
  if (!Value.Check(ConfigSchema, parsed)) {
    const first = [...Value.Errors(ConfigSchema, parsed)][0];
    throw new ConfigError(`${configPath()} is invalid: ${first?.message ?? "unknown error"}`);
  }
  return parsed;
}

/** Write the config back, creating the directory and restricting permissions. */
export function writeConfig(config: Config): void {
  stateDir(".");
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

/** Look up one connection, or undefined when it is not configured. */
export function getConnection(config: Config, name: string): Connection | undefined {
  return config.connections?.[name];
}

/** Database qualifiers a connection's queries may name: its own schema (when it
 * has one), plus any deliberately configured extras. A schema-less connection
 * yields only its extras — an empty list until the user names some. */
export function schemasFor(conn: Connection): string[] {
  return [...(conn.schema !== undefined ? [conn.schema] : []), ...(conn.schemas ?? [])];
}

/**
 * Resolve the effective policy for a connection.
 *
 * prod → allowlist (shared `prod.tables` plus per-connection add/remove).
 * dev/test → open, minus an optional deny list.
 */
export function policyFor(config: Config, name: string, env: Env): Policy {
  if (env === "prod") {
    const base = config.prod?.tables ?? [];
    const override = config.prod?.overrides?.[name];
    const removed = new Set(override?.remove ?? []);
    const allow = [...base.filter((t) => !removed.has(t)), ...(override?.add ?? [])];
    return { kind: "allowlist", allow };
  }
  return { kind: "open", deny: config[env]?.deny ?? [] };
}
