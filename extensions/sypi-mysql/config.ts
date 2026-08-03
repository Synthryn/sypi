/**
 * sypi-mysql/config — connection registry and prod table allowlist,
 * at product-state `mysql.json`. Passwords never live here, only in the
 * credential store. An invalid config refuses everything, never a permissive default.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { Static } from "typebox";
import { Value } from "typebox/value";
import { sypiHome, stateDir } from "@synthryn/sypi-coding-agent";
import { readExtConfig, resolveProfile } from "../../core/profile.ts";
import type { ConfigCoercers } from "../../core/profile.ts";
import type { Env, Policy } from "./gate.ts";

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

export type Connection = Static<typeof ConnectionSchema>;
export type Config = Static<typeof ConfigSchema>;

/** Absolute path of the config file. */
export function configPath(): string {
  return join(sypiHome(), "mysql.json");
}

/** Raised when the config exists but is unusable. Callers refuse on this. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * Read and validate the config. A missing file is an empty config (dev/test are
 * usable with only a connection entry). A malformed file throws: never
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
 * yields only its extras: an empty list until the user names some. */
export function schemasFor(conn: Connection): string[] {
  return [...(conn.schema !== undefined ? [conn.schema] : []), ...(conn.schemas ?? [])];
}

/**
 * prod → allowlist (shared `prod.tables` plus per-connection add/remove);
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

// Profile-first settings: cost budget and connection allowlist live in
// `profile.mysql`, with mysql.json as fallback for connection details.
// Passwords are never read here. A malformed `profile.mysql` block fails
// closed (disables DB access, warns once) without sinking the rest of the profile.

/** Effective mysql settings, resolved profile-first with mysql.json fallback. */
export interface MysqlSettings {
  /** Cost-budget threshold in estimated rows; undefined/0 disables the pre-flight EXPLAIN. */
  readonly costBudgetRows: number | undefined;
  /** Connection-name allowlist; `undefined` permits every mysql.json connection,
   * an empty list permits none. */
  readonly connections: readonly string[] | undefined;
}

/** Reading profile.mysql either yields usable settings or a fail-closed refusal. */
export type MysqlSettingsResult =
  | { readonly ok: true; readonly settings: MysqlSettings }
  | { readonly ok: false; readonly reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty array of non-empty strings: the shape of the connection allowlist. */
function isConnectionList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0);
}

/** A non-negative integer: the shape of costBudgetRows (matches ConfigSchema). */
function isRowBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** The `mysql` block of the active profile, or undefined when unset. */
function mysqlProfileBlock(cwd?: string, projectTrusted = false): unknown {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return undefined;
  // Not a declared Profile field, so reached via an index read.
  return (profile as unknown as Record<string, unknown>)["mysql"];
}

/** Once-per-session dedupe so a persistently malformed block only warns once. */
const warnedMalformed = new Set<string>();

/** Clear the malformed-profile warn dedupe (tests). */
export function resetMysqlProfileWarnings(): void {
  warnedMalformed.clear();
}

function warnOnce(onWarn: ((message: string) => void) | undefined, message: string): void {
  if (onWarn === undefined) return;
  if (warnedMalformed.has(message)) return;
  warnedMalformed.add(message);
  onWarn(message);
}

/** A malformed profile.mysql block fails CLOSED (DB access disabled, user warned once). */
export function readMysqlSettings(
  fallback: Config,
  onWarn?: (message: string) => void,
  cwd?: string,
  projectTrusted = false,
): MysqlSettingsResult {
  const block = mysqlProfileBlock(cwd, projectTrusted);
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
  const coercers: ConfigCoercers<MysqlSettings> = {
    costBudgetRows: (raw) => (isRowBudget(raw) ? raw : undefined),
    connections: (raw) => (isConnectionList(raw) ? raw : undefined),
  };
  const settings = readExtConfig<MysqlSettings>(
    block,
    coercers,
    { costBudgetRows: fallback.costBudgetRows, connections: undefined },
    { onBadKey: (message) => warnOnce(onWarn, message), scope: "mysql" },
  );
  return { ok: true, settings };
}
