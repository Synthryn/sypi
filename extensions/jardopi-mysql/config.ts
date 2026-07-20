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
import {
  activeProfile,
  jardopiHome,
  readExtConfig,
  readProfile,
  stateDir,
} from "../../core/index.ts";
import type { ConfigCoercers } from "../../core/index.ts";
import type { Env, Policy } from "./gate.ts";

/**
 * SSH tunnel metadata, populated by the import flow from a MySQL
 * Workbench export. It is NOT a secret — `keyFile` is a path on disk, never a
 * key. When present, every connection is routed through the bastion via
 * tunnel.ts (host-key-verified against known_hosts, fail closed); the import
 * flow resolves `keyFile` against the configured `keyDir`.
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
   * A deliberate "no default schema" choice. Distinguishes a connection
   * the user has chosen to keep schema-less from one that simply has not been
   * asked yet: when true, the first-use schema picker no longer prompts. Only
   * ever set when `schema` is absent — picking a real schema clears it.
   */
  noDefaultSchema: Type.Optional(Type.Boolean()),
  ssh: Type.Optional(SshSchema),
  /**
   * TLS mode for the MySQL connection itself (independent of any SSH tunnel).
   * "required" = TLS without CA verification (Workbench's default posture);
   * "verify" = TLS verified against the system trust store; "off" = plain TCP,
   * never upgraded. Absent = plain TCP, but a server that refuses with
   * `require_secure_transport=ON` (error 3159) is retried once over TLS as if
   * "required" — set "off" to forbid even that.
   */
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
  /**
   * Directory holding SSH `.pem` keys. When an imported connection's stored
   * `ssh.keyFile` no longer exists, `<keyDir>/<basename>` is tried as a fallback
   *. Set via the /mysql board; never an env var.
   */
  keyDir: Type.Optional(Type.String({ minLength: 1 })),
  /**
   * Cost-budget threshold in estimated rows. When set to a positive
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

// ---------------------------------------------------------------------------
// Profile-first settings.
//
// The cost budget and the connection-name allowlist now live in `profile.mysql`;
// mysql.json remains the fallback / migration source for the budget and the
// registry of connection DETAILS (host/port/user/schema). PASSWORDS ARE NEVER
// READ HERE — they live only in the OS keyring, keyed by connection name, and
// this reader only ever touches non-secret tunables.
//
// Fail-closed: a malformed `profile.mysql` block DISABLES all DB access and warns
// the user once, and NEVER invalidates the whole profile (the block is read
// defensively, outside core's strict profile Check — one bad subfield here can
// not sink the rest of the profile). A security boundary must never degrade into
// a permissive default, so a bad value refuses rather than falling back.
// ---------------------------------------------------------------------------

/** Effective mysql settings, resolved profile-first with mysql.json fallback. */
export interface MysqlSettings {
  /** Cost-budget threshold in estimated rows; undefined/0 disables the pre-flight EXPLAIN. */
  readonly costBudgetRows: number | undefined;
  /**
   * Connection-name allowlist. `undefined` means the profile sets no allowlist,
   * so every mysql.json connection is usable (back-compat). A list gates the
   * agent to exactly those names — a connection outside it is refused even when
   * mysql.json defines it; an empty list permits none.
   */
  readonly connections: readonly string[] | undefined;
}

/** Reading profile.mysql either yields usable settings or a fail-closed refusal. */
export type MysqlSettingsResult =
  | { readonly ok: true; readonly settings: MysqlSettings }
  | { readonly ok: false; readonly reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty array of non-empty strings — the shape of the connection allowlist. */
function isConnectionList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0);
}

/** A non-negative integer — the shape of costBudgetRows (matches ConfigSchema). */
function isRowBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * The `mysql` block of the active profile, or undefined when unset. Read through
 * core's defensive profile reader: `mysql` is an extra key core's strict Check
 * deliberately does not validate, so a malformed block never rejects the profile.
 */
function mysqlProfileBlock(): unknown {
  const profile = readProfile(activeProfile());
  if (profile === undefined) return undefined;
  // `mysql` is a profile key the typed Profile interface does not declare (it is
  // an extra block core's strict Check leaves unvalidated), so reach it via an
  // index read rather than a property access.
  return (profile as unknown as Record<string, unknown>)["mysql"];
}

/** Once-per-session dedupe for the fail-closed warning, so a persistently
 * malformed block nags the user exactly once (matching core's warn-on-bad). */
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

/**
 * Resolve the effective mysql settings, profile-first.
 *
 * `fallback` is the parsed mysql.json: the cost budget falls back to it when the
 * profile omits one, and it stays the registry of connection details throughout.
 * A malformed profile.mysql block fails CLOSED — DB access disabled (ok:false)
 * and the user warned once — because both settings gate what the agent may do and
 * neither may quietly widen. `onWarn` is wired by the caller to
 * `ctx.ui.notify(message, "warning")`. The happy-path read goes through core's
 * `readExtConfig`, so an absent key silently takes its fallback.
 */
export function readMysqlSettings(
  fallback: Config,
  onWarn?: (message: string) => void,
): MysqlSettingsResult {
  const block = mysqlProfileBlock();
  if (block === undefined) {
    // No profile.mysql — pure mysql.json (migration source), no agent allowlist.
    return {
      ok: true,
      settings: { costBudgetRows: fallback.costBudgetRows, connections: undefined },
    };
  }
  // Present but structurally invalid → fail closed. Each branch disables access
  // rather than defaulting: readExtConfig's reject-to-default would be fail-OPEN
  // for a security boundary whose permissive default is "every connection".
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
  // Valid block: read defensively, profile-first with the mysql.json fallback.
  // The guard above already rejected any present-but-bad value, so the coercers
  // here only ever accept or fall through an absent key to its fallback.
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
