/**
 * sypi-mysql/config — connection registry and prod table allowlist,
 * at product-state `mysql.json`. Passwords never live here, only in the
 * credential store. An invalid config refuses everything, never a permissive default.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Value } from "typebox/value";
import {
  getAgentDir,
  productStateDir,
  readExtConfig,
} from "@synthryn/sypi-coding-agent/extension-api";
/** SSH tunnel metadata. Not a secret: `keyFile` is a path on disk, never a key.
 * When present, connections route through tunnel.ts (host-key-verified, fail closed). */
const SshSchema = Type.Object({
  host: Type.String({ minLength: 1 }),
  user: Type.Optional(Type.String({ minLength: 1 })),
  keyFile: Type.Optional(Type.String({ minLength: 1 })),
});
export const ConnectionSchema = Type.Object({
  /** SQL engine this connection speaks; omitted means the default engine.
   * Validated against the dialect registry at use time, not here, so an
   * unknown value refuses that one connection rather than the whole file. */
  engine: Type.Optional(Type.String({ minLength: 1 })),
  host: Type.String({ minLength: 1 }),
  port: Type.Integer({ minimum: 1, maximum: 65535 }),
  user: Type.String({ minLength: 1 }),
  /** Default database. Optional: a schema-less connection discovers schemas at
   * query time, and queries must then name their database. */
  schema: Type.Optional(Type.String({ minLength: 1 })),
  /** Extra database qualifiers this connection may name, beyond `schema`. By
   * default only the connection's own `schema` is reachable; widen only deliberately. */
  schemas: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  /** Marks a connection as deliberately schema-less, so the first-use schema
   * picker stops prompting. Cleared once a real schema is picked. */
  noDefaultSchema: Type.Optional(Type.Boolean()),
  ssh: Type.Optional(SshSchema),
  /** TLS mode, independent of any SSH tunnel. "required" = TLS without CA
   * verification; "verify" = verified against the system trust store; "off" = plain
   * TCP even if the server demands TLS (error 3159 otherwise triggers one retry over TLS). */
  ssl: Type.Optional(
    Type.Union([Type.Literal("required"), Type.Literal("verify"), Type.Literal("off")]),
  ),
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
  /** Directory holding SSH `.pem` keys; `<keyDir>/<basename>` is tried when a
   * connection's stored `ssh.keyFile` no longer exists. */
  keyDir: Type.Optional(Type.String({ minLength: 1 })),
  /** Row-estimate threshold: `op:'query'` runs a cheap EXPLAIN first and refuses
   * a query over budget unless `acceptCost:true`. Absent/0 disables the gate. */
  costBudgetRows: Type.Optional(Type.Integer({ minimum: 0 })),
});
/** Absolute path of the config file. */
export function configPath() {
  return join(getAgentDir(), "mysql.json");
}
/** Raised when the config exists but is unusable. Callers refuse on this. */
export class ConfigError extends Error {
  name = "ConfigError";
}
/**
 * Read and validate the config. A missing file is an empty config (dev/test are
 * usable with only a connection entry). A malformed file throws: never
 * degrades into a permissive default.
 */
export function readConfig() {
  let raw;
  try {
    raw = readFileSync(configPath(), "utf8");
  } catch {
    return {};
  }
  let parsed;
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
export function writeConfig(config) {
  productStateDir();
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
/** Look up one connection, or undefined when it is not configured. */
export function getConnection(config, name) {
  return config.connections?.[name];
}
/** Database qualifiers a connection's queries may name: its own schema (when it
 * has one), plus any deliberately configured extras. A schema-less connection
 * yields only its extras: an empty list until the user names some. */
export function schemasFor(conn) {
  return [...(conn.schema !== undefined ? [conn.schema] : []), ...(conn.schemas ?? [])];
}
/**
 * prod → allowlist (shared `prod.tables` plus per-connection add/remove);
 * dev/test → open, minus an optional deny list.
 */
export function policyFor(config, name, env) {
  if (env === "prod") {
    const base = config.prod?.tables ?? [];
    const override = config.prod?.overrides?.[name];
    const removed = new Set(override?.remove ?? []);
    const allow = [...base.filter((t) => !removed.has(t)), ...(override?.add ?? [])];
    return { kind: "allowlist", allow };
  }
  return { kind: "open", deny: config[env]?.deny ?? [] };
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** A non-empty array of non-empty strings: the shape of the connection allowlist. */
function isConnectionList(value) {
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0);
}
/** A non-negative integer: the shape of costBudgetRows (matches ConfigSchema). */
function isRowBudget(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
/** Once-per-session dedupe so a persistently malformed block only warns once. */
const warnedMalformed = new Set();
/** Clear the malformed-profile warn dedupe (tests). */
export function resetMysqlProfileWarnings() {
  warnedMalformed.clear();
}
function warnOnce(onWarn, message) {
  if (onWarn === undefined) return;
  if (warnedMalformed.has(message)) return;
  warnedMalformed.add(message);
  onWarn(message);
}
/** A malformed profile.mysql block fails CLOSED (DB access disabled, user warned once). */
export function readMysqlSettings(fallback, block, onWarn) {
  if (block === undefined) {
    return {
      ok: true,
      settings: { costBudgetRows: fallback.costBudgetRows, connections: undefined },
    };
  }
  if (!isPlainObject(block)) {
    warnOnce(
      onWarn,
      'profile setting "mysql" is invalid (expected an object) — MySQL access is disabled',
    );
    return {
      ok: false,
      reason: "profile.mysql is malformed (expected an object); refusing all connections",
    };
  }
  if ("connections" in block && !isConnectionList(block["connections"])) {
    warnOnce(
      onWarn,
      'profile setting "mysql.connections" is invalid (expected an array of connection names) — MySQL access is disabled',
    );
    return {
      ok: false,
      reason:
        "profile.mysql.connections is malformed (expected an array of connection names); refusing all connections",
    };
  }
  if ("costBudgetRows" in block && !isRowBudget(block["costBudgetRows"])) {
    warnOnce(
      onWarn,
      'profile setting "mysql.costBudgetRows" is invalid (expected a non-negative integer) — MySQL access is disabled',
    );
    return {
      ok: false,
      reason:
        "profile.mysql.costBudgetRows is malformed (expected a non-negative integer); refusing all connections",
    };
  }
  const coercers = {
    costBudgetRows: (raw) => (isRowBudget(raw) ? raw : undefined),
    connections: (raw) => (isConnectionList(raw) ? raw : undefined),
  };
  const settings = readExtConfig(
    block,
    coercers,
    { costBudgetRows: fallback.costBudgetRows, connections: undefined },
    { onBadKey: (message) => warnOnce(onWarn, message), scope: "mysql" },
  );
  return { ok: true, settings };
}
