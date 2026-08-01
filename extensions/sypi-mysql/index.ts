/**
 * sypi-mysql — read-only MySQL access for the agent.
 *
 * dev/test are usable freely; prod is refused unless the human has unlocked one
 * connection, in-session, with a TTL, via `/mysql` (unreachable by the model).
 * Read-only rests on five independent layers; see gate.ts and db.ts.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { boardWithSeparator, mountBoard } from "../../core/tui/board.ts";
import type { CredentialStore } from "../../core/credentials.ts";
import { toolCardRenderers } from "../../core/toolcard.ts";
import { CredentialStoreUnavailableError, keyringStore } from "../../core/credentials.ts";
import { mysqlCardSpec } from "./render.ts";
import { audit } from "./audit.ts";
import type { Config, Connection } from "./config.ts";
import {
  ConfigError,
  getConnection,
  policyFor,
  readConfig,
  readMysqlSettings,
  schemasFor,
  writeConfig,
} from "./config.ts";
import type { ImportedConnection } from "./import.ts";
import { mergeImport, parseJdbcText, parseWorkbenchXml, resolveKeyFile } from "./import.ts";
import type { TunnelAuth } from "./tunnel.ts";
import { splitSshHost } from "./tunnel.ts";
import type { QueryOptions, Runner } from "./db.ts";
import { dispatchingRunner, drivenEngines, runnerFor } from "./db.ts";
import type { Env, GateContext, ParseFn, ParsedStatement, Policy } from "./gate.ts";
import { checkSql, envOf, hostLooksProd, isAllowed } from "./gate.ts";
import { dialectFor, supportedEngines, type SqlDialect } from "./dialect.ts";
import {
  costBudgetMessage,
  explainRowCeiling,
  extractPlanText,
  parseExplainTree,
  renderCostTree,
} from "./explain.ts";

/** Credential-store service name. Also the keyring "service" for every entry. */
const SERVICE = "sypi-mysql";

/** Credential-store account for a connection's optional SSH password, distinct
 * from its MySQL password. Never touches disk. */
function sshAccount(name: string): string {
  return `${name}#ssh`;
}

/** Menu labels. Exported so tests select by the exact string the user sees. */
export const ADD = "+ Add connection";
export const IMPORT = "Import connections";
/** Stable row value for the SSH-key-directory row; its label is dynamic. */
export const KEY_DIR = "SSH key directory";
export const PROD_TABLES = "Prod table allowlist";
export const LOCK_ALL = "Lock all prod";
export const DONE = " Done";
export const TEST = "Test connection";
export const TABLES = "List tables";
export const SET_PASSWORD = "Set password";
/** Stable row value for the default-schema row; its label is dynamic. */
export const SET_SCHEMA = "Default schema";
/** Picker row that persists a deliberate schema-less choice. */
export const SCHEMA_NONE = "(none — no default)";
export const UNLOCK = "Unlock prod for 30 min";
export const LOCK_ONE = "Lock now";
export const REMOVE = " Remove connection";
export const BACK = " Back";
export const ADD_TABLE = "+ Allow a table";
export const IMPORT_XML = "MySQL Workbench connections.xml file";
export const IMPORT_KV = "Paste JDBC url / key=value / JSON";
export const CANCEL = " Cancel";
export const ENV_DEV = "dev — agent reads freely";
export const ENV_TEST = "test — agent reads freely";
export const ENV_PROD = "prod — locked; allowlisted tables only";

/** What the `/mysql` handler needs from ctx. `custom` mounts a Convention-A board;
 * its tui/theme/keybindings args are unused here, so typed `unknown`. */
interface CommandCtx {
  cwd: string;
  isProjectTrusted(): boolean;
  hasUI: boolean;
  ui: {
    select: (title: string, options: string[]) => Promise<string | undefined>;
    input: (title: string, placeholder?: string) => Promise<string | undefined>;
    confirm: (title: string, message: string) => Promise<boolean>;
    notify: (message: string, level?: "info" | "warning" | "error") => void;
    custom: <T>(
      factory: (
        tui: unknown,
        theme: unknown,
        keybindings: unknown,
        done: (result: T) => void,
      ) => Component,
      options: { overlay: boolean },
    ) => Promise<T>;
  };
}

/** How long a prod unlock lasts. Short on purpose. */
const UNLOCK_TTL_MS = 30 * 60 * 1000;

/** Injection points, so tests never open a socket or touch the real keyring. */
export type Deps = {
  readonly store?: CredentialStore | undefined;
  readonly runner?: Runner | undefined;
  readonly now?: (() => number) | undefined;
};

type ParserModule = {
  Parser: new () => {
    parse(sql: string, opt: { database: string }): { ast: unknown; tableList?: string[] };
  };
};

const parseByDialect = new Map<string, ParseFn>();

/** Load node-sql-parser lazily and adapt it to the gate's plain-data shape,
 * pinned to `dialect`'s grammar. The package is CommonJS, so the constructor
 * may arrive under `default`. */
async function getParse(dialect: SqlDialect): Promise<ParseFn> {
  const cached = parseByDialect.get(dialect.parserDialect);
  if (cached !== undefined) return cached;
  const mod = (await import("node-sql-parser")) as unknown as ParserModule & {
    default?: ParserModule;
  };
  const ParserCtor = mod.Parser ?? mod.default?.Parser;
  if (ParserCtor === undefined) throw new Error("node-sql-parser: Parser constructor not found");
  const parser = new ParserCtor();
  const parse: ParseFn = (sql: string): Omit<ParsedStatement, "blanked"> => {
    const result = parser.parse(sql, { database: dialect.parserDialect });
    const ast: unknown = result.ast;
    const statements: unknown[] = Array.isArray(ast) ? ast : [ast];
    const types = statements.map((s): string | null => {
      if (typeof s !== "object" || s === null || !("type" in s)) return null;
      const t = (s as { type: unknown }).type;
      return typeof t === "string" ? t : null;
    });
    let cteCount = 0;
    if (!Array.isArray(ast) && typeof ast === "object" && ast !== null && "with" in ast) {
      const withClause = (ast as { with: unknown }).with;
      if (Array.isArray(withClause)) cteCount = withClause.length;
    }
    return { types, tableList: result.tableList ?? [], cteCount };
  };
  parseByDialect.set(dialect.parserDialect, parse);
  return parse;
}

/** Escape a MySQL identifier for safe interpolation into SHOW/DESCRIBE. */
export function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

/** A table name we are willing to interpolate. Anything else is refused. */
export function isPlainIdent(name: string): boolean {
  return /^[A-Za-z0-9_$]+$/.test(name);
}

/** MySQL's server-managed schemas. Real user data never lives here, so the
 * default-schema picker lists them last rather than first. */
const SYSTEM_SCHEMAS: ReadonlySet<string> = new Set([
  "information_schema",
  "performance_schema",
  "mysql",
  "sys",
]);

/** Orders discovered database names for the picker: user schemas first, system
 * schemas last. Matching is case-insensitive (db-name case is filesystem-dependent). */
export function orderSchemas(dbs: readonly string[]): string[] {
  const user: string[] = [];
  const system: string[] = [];
  for (const db of dbs) (SYSTEM_SCHEMAS.has(db.toLowerCase()) ? system : user).push(db);
  return [...user, ...system];
}

/** Expand a leading `~` to the user's home directory. Idempotent on absolute
 * paths, so it is safe to apply to every path crossing the fs boundary. */
export function expandTilde(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  details: unknown;
  isError?: boolean;
};

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

/** Default profile-warn sink before a tool call / command captures a real one. */
const noopNotify = (_message: string): void => {};

/** Session-scoped prod grants. In memory only: a persisted grant could outlive
 * the session and silently re-authorise a later one. */
class Grants {
  private readonly granted = new Map<string, number>();
  constructor(private readonly now: () => number) {}

  grant(conn: string): number {
    const expires = this.now() + UNLOCK_TTL_MS;
    this.granted.set(conn, expires);
    return expires;
  }

  has(conn: string): boolean {
    const expires = this.granted.get(conn);
    if (expires === undefined) return false;
    if (this.now() >= expires) {
      this.granted.delete(conn);
      return false;
    }
    return true;
  }

  remainingMs(conn: string): number {
    const expires = this.granted.get(conn);
    if (expires === undefined) return 0;
    return Math.max(0, expires - this.now());
  }

  /** Revoke the grant for one connection, leaving every other grant intact.
   * "Lock now" targets a single connection; clearing all would silently lock
   * connections the user did not select. */
  revoke(conn: string): void {
    this.granted.delete(conn);
  }

  clear(): void {
    this.granted.clear();
  }

  active(): string[] {
    return [...this.granted.keys()].filter((c) => this.has(c));
  }
}

/** Resolve a connection to (env, config entry, dialect), refusing anything unrecognised. */
function resolve(
  config: Config,
  name: string,
):
  | { readonly env: Env; readonly conn: Connection; readonly dialect: SqlDialect }
  | { readonly error: string } {
  const env = envOf(name);
  if (env === undefined) {
    return {
      error: `'${name}' has no recognised environment prefix; connections must be named dev-*, test-* or prod-*`,
    };
  }
  const conn = getConnection(config, name);
  if (conn === undefined)
    return { error: `'${name}' is not configured. A human can add it from /mysql.` };
  if (env !== "prod" && hostLooksProd(conn.host)) {
    return {
      error: `'${name}' is named ${env} but its host '${conn.host}' looks like production; refusing. Fix the config.`,
    };
  }
  // No dialect means no rules to gate the engine with, so the connection is
  // refused rather than checked against some other engine's rules.
  const dialect = dialectFor(conn.engine);
  if (dialect === undefined) {
    return {
      error: `'${name}' declares engine '${conn.engine ?? ""}', which this tool cannot gate; supported: ${supportedEngines().join(", ")}`,
    };
  }
  // Gating an engine and connecting to it are separate capabilities: a dialect
  // row without a driver would pass the gate and then fail mid-query.
  if (runnerFor(conn.engine) === undefined) {
    return {
      error: `'${name}' declares engine '${conn.engine ?? ""}', which this tool can gate but cannot connect to; connectable: ${drivenEngines().join(", ")}`,
    };
  }
  return { env, conn, dialect };
}

/** Read config, or notify and return undefined. Invalid config disables everything. */
function loadConfig(c: CommandCtx): Config | undefined {
  try {
    return readConfig();
  } catch (error) {
    c.ui.notify(error instanceof ConfigError ? error.message : String(error), "error");
    return undefined;
  }
}

/** Read-only listing for contexts with no interactive UI. */
function notifyStatus(c: CommandCtx): void {
  let config: Config;
  try {
    config = readConfig();
  } catch (error) {
    c.ui.notify(error instanceof ConfigError ? error.message : String(error), "error");
    return;
  }
  const names = Object.keys(config.connections ?? {});
  if (names.length === 0) {
    c.ui.notify(
      "No MySQL connections configured. Run /mysql with an interactive session to add one.",
      "info",
    );
    return;
  }
  const lines = names.map((n) => {
    const conn = config.connections?.[n];
    return conn === undefined
      ? n
      : `${n}  [${envOf(n) ?? "UNPREFIXED"}]  ${conn.user}@${conn.host}/${conn.schema ?? "(no schema)"}`;
  });
  c.ui.notify(`MySQL connections:\n${lines.join("\n")}`, "info");
}

// --- board (Convention A) -------------------------------------------------
// `/mysql` renders a `SelectList` centered over the transcript via
// `mountBoard(height:"centered")`. Enter acts on the highlighted row, Esc dismisses.

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 72,
};

/** Key legend for the top-level connections board (drawn on the frame footer). */
const MAIN_BOARD_LEGEND = "↑↓ move · enter open · q/esc close";
/** Key legend for a connection's drill-in board. */
const CONNECTION_BOARD_LEGEND = "↑↓ move · enter select · q/esc back";
/** Key legend for the default-schema picker board. */
const SCHEMA_BOARD_LEGEND = "↑↓ move · enter pick · q/esc cancel";

/** `c` is the real `ExtensionContext` narrowed to {@link CommandCtx}; `mountBoard`
 * needs the full `ui` type, hence the cast. */
function centeredBoard<T>(
  c: CommandCtx,
  build: (done: (result: T) => void) => Component,
  spec: { readonly title: string; readonly legend: string },
): Promise<T> {
  return mountBoard<T>(c as unknown as Pick<ExtensionContext, "ui">, build, {
    height: "centered",
    title: spec.title,
    legend: () => [spec.legend],
  });
}

/** What Enter on a top-level board row does (undefined = Esc/dismiss). */
export type MysqlAction =
  | { readonly kind: "connection"; readonly name: string }
  | { readonly kind: "add" }
  | { readonly kind: "import" }
  | { readonly kind: "keyDir" }
  | { readonly kind: "prodTables" }
  | { readonly kind: "lockAll" }
  | { readonly kind: "done" };

/** What Enter on a connection drill-in row does (undefined = Esc/dismiss). */
export type ConnAction =
  | { readonly kind: "test" }
  | { readonly kind: "tables" }
  | { readonly kind: "setPassword" }
  | { readonly kind: "setSchema" }
  | { readonly kind: "unlock" }
  | { readonly kind: "lock" }
  | { readonly kind: "remove" }
  | { readonly kind: "back" };

/** A board row: what the user sees, plus the typed action Enter performs. */
interface BoardRow<A> {
  readonly item: SelectItem;
  readonly action: A;
}

/** Label for the SSH-key-directory row: the setting name and its current value. */
export function keyDirLabel(keyDir: string | undefined): string {
  return `${KEY_DIR}: ${keyDir ?? "(not set)"}`;
}

/** `PROD_TABLES` and `LOCK_ALL` rows appear only when a prod connection exists /
 * a grant is active. */
export function mainBoardRows(
  connections: readonly { readonly value: string; readonly label: string }[],
  opts: {
    readonly hasProd: boolean;
    readonly hasActiveGrant: boolean;
    readonly keyDir: string | undefined;
  },
): BoardRow<MysqlAction>[] {
  const rows: BoardRow<MysqlAction>[] = connections.map((c) => ({
    item: { value: c.value, label: c.label },
    action: { kind: "connection", name: c.value },
  }));
  rows.push({ item: { value: ADD, label: ADD }, action: { kind: "add" } });
  rows.push({ item: { value: IMPORT, label: IMPORT }, action: { kind: "import" } });
  rows.push({
    item: { value: KEY_DIR, label: keyDirLabel(opts.keyDir) },
    action: { kind: "keyDir" },
  });
  if (opts.hasProd) {
    rows.push({ item: { value: PROD_TABLES, label: PROD_TABLES }, action: { kind: "prodTables" } });
  }
  if (opts.hasActiveGrant) {
    rows.push({ item: { value: LOCK_ALL, label: LOCK_ALL }, action: { kind: "lockAll" } });
  }
  rows.push({ item: { value: DONE, label: DONE }, action: { kind: "done" } });
  return rows;
}

/** A connection's drill-in rows: Test/Tables/Set-password, then Unlock-or-Lock
 * (prod only), Remove, and Back. */
export function connectionBoardRows(opts: {
  readonly isProd: boolean;
  readonly unlocked: boolean;
  readonly schemaLabel?: string | undefined;
}): BoardRow<ConnAction>[] {
  const rows: BoardRow<ConnAction>[] = [
    { item: { value: TEST, label: TEST }, action: { kind: "test" } },
    { item: { value: TABLES, label: TABLES }, action: { kind: "tables" } },
    { item: { value: SET_PASSWORD, label: SET_PASSWORD }, action: { kind: "setPassword" } },
  ];
  // Never offered on prod: SHOW DATABASES would defeat the table allowlist.
  if (!opts.isProd) {
    rows.push({
      item: { value: SET_SCHEMA, label: opts.schemaLabel ?? SET_SCHEMA },
      action: { kind: "setSchema" },
    });
  }
  if (opts.isProd) {
    rows.push(
      opts.unlocked
        ? { item: { value: LOCK_ONE, label: LOCK_ONE }, action: { kind: "lock" } }
        : { item: { value: UNLOCK, label: UNLOCK }, action: { kind: "unlock" } },
    );
  }
  rows.push({ item: { value: REMOVE, label: REMOVE }, action: { kind: "remove" } });
  rows.push({ item: { value: BACK, label: BACK }, action: { kind: "back" } });
  return rows;
}

/** The top-level board: a `SelectList` whose Enter resolves the row's typed
 * action, Esc resolves `undefined`. `listTheme` is injected for tests. */
export function createMysqlBoard(
  rows: readonly BoardRow<MysqlAction>[],
  listTheme: SelectListTheme,
  done: (result: MysqlAction | undefined) => void,
): SelectList {
  const list = new SelectList(
    rows.map((r) => r.item),
    BOARD_MAX_VISIBLE,
    listTheme,
    BOARD_LAYOUT,
  );
  const byValue = new Map<string, MysqlAction>(rows.map((r) => [r.item.value, r.action] as const));
  list.onSelect = (item): void => {
    done(byValue.get(item.value) ?? { kind: "done" });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/** A connection's drill-in board. Title rides the centered frame's top rule
 * (see {@link centeredBoard}), so the list stands bare. */
export function createConnectionBoard(
  rows: readonly BoardRow<ConnAction>[],
  listTheme: SelectListTheme,
  done: (result: ConnAction | undefined) => void,
): SelectList {
  const list = new SelectList(
    rows.map((r) => r.item),
    BOARD_MAX_VISIBLE,
    listTheme,
    BOARD_LAYOUT,
  );
  const byValue = new Map<string, ConnAction>(rows.map((r) => [r.item.value, r.action] as const));
  list.onSelect = (item): void => {
    done(byValue.get(item.value) ?? { kind: "back" });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/** Same shape as {@link createConnectionBoard}: title rides the frame, list stands bare. */
export function createSchemaBoard(
  values: readonly string[],
  listTheme: SelectListTheme,
  done: (result: string | undefined) => void,
): SelectList {
  const list = new SelectList(
    values.map((v) => ({ value: v, label: v })),
    BOARD_MAX_VISIBLE,
    listTheme,
    BOARD_LAYOUT,
  );
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/** Edit the SSH key directory used as a fallback for stale `ssh.keyFile`
 * paths. Blank clears it. Stored in the mysql config, never an env var. */
async function keyDirFlow(c: CommandCtx, config: Config): Promise<void> {
  const current = config.keyDir ?? "";
  const raw = await c.ui.input(
    "SSH key directory (blank to clear)",
    current === "" ? "~/keys" : current,
  );
  if (raw === undefined) return c.ui.notify("Cancelled.", "info");
  const trimmed = raw.trim();
  if (trimmed === "") {
    const next: Config = { ...config };
    delete next.keyDir;
    writeConfig(next);
    return c.ui.notify("SSH key directory cleared.", "info");
  }
  writeConfig({ ...config, keyDir: trimmed });
  c.ui.notify(`SSH key directory set to ${trimmed}.`, "info");
}

export default function sypiMysql(pi: ExtensionAPI, deps: Deps = {}): void {
  const store = deps.store ?? keyringStore();
  const runner = deps.runner ?? dispatchingRunner;
  const now = deps.now ?? ((): number => Date.now());
  const grants = new Grants(now);

  // Latest UI notifier, captured per call so readMysqlSettings can warn about a
  // mistyped profile.mysql setting even though `prepare` has no ctx of its own.
  let warnProfile: (message: string) => void = noopNotify;

  /** Everything the query path needs, or a refusal. Shared by `query`/`schema`. */
  async function prepare(
    name: string,
    cwd?: string,
    projectTrusted = false,
  ): Promise<
    | {
        readonly env: Env;
        readonly conn: Connection;
        readonly policy: Policy;
        readonly password: string;
        readonly gate: GateContext;
        readonly costBudgetRows: number | undefined;
        /** SSH bastion auth when the connection carries `ssh:` metadata; every
         * runner call must pass this through or the tunnel silently drops. */
        readonly tunnel: TunnelAuth | undefined;
      }
    | {
        readonly error: string;
      }
  > {
    let config: Config;
    try {
      config = readConfig();
    } catch (error) {
      if (error instanceof ConfigError)
        return { error: `${error.message} (refusing all connections)` };
      throw error;
    }

    // Profile-first: cost budget + connection allowlist. A malformed
    // profile.mysql block fails closed here (see readMysqlSettings).
    const settings = readMysqlSettings(config, warnProfile, cwd, projectTrusted);
    if (!settings.ok) return { error: settings.reason };

    const resolved = resolve(config, name);
    if ("error" in resolved) return { error: resolved.error };
    const { env, conn, dialect } = resolved;

    // A connection not in the profile allowlist is refused regardless of mysql.json.
    const allowlist = settings.settings.connections;
    if (allowlist !== undefined && !allowlist.includes(name)) {
      return { error: `'${name}' is not in the profile's MySQL connection allowlist.` };
    }

    if (env === "prod" && !grants.has(name)) {
      return {
        error:
          `'${name}' is a production connection and is locked. ` +
          `A human must unlock it from /mysql (select the connection → "${UNLOCK}").`,
      };
    }

    let password: string | undefined;
    try {
      password = await store.get(SERVICE, name);
    } catch (error) {
      if (error instanceof CredentialStoreUnavailableError) return { error: error.message };
      throw error;
    }
    if (password === undefined) {
      return {
        error: `no stored password for '${name}'. A human can set one from /mysql (select it → "${SET_PASSWORD}").`,
      };
    }

    // A store failure fetching the SSH password is not fatal: key/agent auth may still carry it.
    let tunnel: TunnelAuth | undefined;
    if (conn.ssh !== undefined) {
      let sshPassword: string | undefined;
      try {
        sshPassword = await store.get(SERVICE, sshAccount(name));
      } catch {
        sshPassword = undefined;
      }
      const { host: sshHost, port: sshPort } = splitSshHost(conn.ssh.host);
      const keyPath =
        conn.ssh.keyFile !== undefined
          ? resolveKeyFile(conn.ssh.keyFile, config.keyDir, existsSync)
          : undefined;
      tunnel = {
        host: sshHost,
        ...(sshPort !== undefined ? { port: sshPort } : {}),
        ...(conn.ssh.user !== undefined ? { user: conn.ssh.user } : {}),
        ...(keyPath !== undefined ? { keyPath } : {}),
        ...(sshPassword !== undefined ? { password: sshPassword } : {}),
      };
    }

    return {
      env,
      conn,
      policy: policyFor(config, name, env),
      password,
      gate: { env, schemas: schemasFor(conn), dialect },
      costBudgetRows: settings.settings.costBudgetRows,
      tunnel,
    };
  }

  /** `policyOverride` is only for `op:'schema'` on prod (already table-checked
   * by hand); never pass it for model-originated SQL. */
  async function runGated(
    name: string,
    sql: string,
    op: string,
    options: QueryOptions,
    cwd?: string,
    projectTrusted = false,
    policyOverride?: Policy,
    acceptCost = false,
  ): Promise<ToolResult> {
    const prepared = await prepare(name, cwd, projectTrusted);
    if ("error" in prepared) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: prepared.error });
      return fail(prepared.error);
    }
    const { conn, password, gate } = prepared;
    const policy = policyOverride ?? prepared.policy;

    const parse = await getParse(gate.dialect);
    const verdict = checkSql(sql, gate, policy, parse);
    if (!verdict.ok) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: verdict.reason });
      return fail(`Refused: ${verdict.reason}`);
    }

    // Cost-budget gate (op:'query' only, opt-in via config).
    if (op === "query" && !acceptCost) {
      const over = await costPreflight(prepared, sql);
      if (over !== undefined) {
        audit({ conn: name, op, sql, verdict: "refuse", reason: over });
        return fail(over);
      }
    }

    try {
      const result = await runner(conn, password, sql, options, prepared.tunnel);
      audit({ conn: name, op, sql, verdict: "allow", rows: result.rows.length, ms: result.ms });
      const body = JSON.stringify(
        { fields: result.fields, rowCount: result.rows.length, rows: result.rows },
        null,
        2,
      );
      return ok(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      audit({ conn: name, op, sql, verdict: "error", reason: message });
      return fail(`Query failed: ${message}`);
    }
  }

  /** A disabled budget or a failed EXPLAIN both return `undefined`: this can
   * only ever refuse, never mask the real query's own error. */
  async function costPreflight(
    prepared: {
      readonly conn: Connection;
      readonly password: string;
      readonly costBudgetRows: number | undefined;
      readonly tunnel: TunnelAuth | undefined;
    },
    sql: string,
  ): Promise<string | undefined> {
    const budget = prepared.costBudgetRows;
    if (budget === undefined || budget <= 0) return undefined;
    try {
      const result = await runner(
        prepared.conn,
        prepared.password,
        `EXPLAIN ${sql}`,
        {},
        prepared.tunnel,
      );
      const ceiling = explainRowCeiling(result.rows);
      return ceiling.rowProduct > budget ? costBudgetMessage(ceiling, budget) : undefined;
    } catch {
      // EXPLAIN failed: don't block the real query, let it run and report its own outcome.
      return undefined;
    }
  }

  /** EXPLAIN ANALYZE executes the SQL, so it passes the full read-only gate first;
   * `op:explainAnalyze` runs the same cost-budget pre-flight as `op:query`. */
  async function runExplain(
    name: string,
    sql: string,
    analyze: boolean,
    options: QueryOptions,
    cwd?: string,
    projectTrusted = false,
    acceptCost = false,
  ): Promise<ToolResult> {
    const op = analyze ? "explainAnalyze" : "explain";
    const prepared = await prepare(name, cwd, projectTrusted);
    if ("error" in prepared) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: prepared.error });
      return fail(prepared.error);
    }
    const { conn, password, gate, policy } = prepared;
    const parse = await getParse(gate.dialect);
    const verdict = checkSql(sql, gate, policy, parse);
    if (!verdict.ok) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: verdict.reason });
      return fail(`Refused: ${verdict.reason}`);
    }
    const parsed = parse(sql);
    if (parsed.types.length !== 1 || parsed.types[0] !== "select") {
      return fail("EXPLAIN is only supported for a single SELECT statement here.");
    }
    if (analyze && !acceptCost) {
      const over = await costPreflight(prepared, sql);
      if (over !== undefined) {
        audit({ conn: name, op, sql, verdict: "refuse", reason: over });
        return fail(over);
      }
    }
    const explainSql = analyze ? `EXPLAIN ANALYZE ${sql}` : `EXPLAIN FORMAT=TREE ${sql}`;
    try {
      const result = await runner(conn, password, explainSql, options, prepared.tunnel);
      const tree = renderCostTree(parseExplainTree(extractPlanText(result.rows)), {
        analyze,
        conn: name,
      });
      audit({ conn: name, op, sql, verdict: "allow", rows: result.rows.length, ms: result.ms });
      return ok(tree);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      audit({ conn: name, op, sql, verdict: "error", reason: message });
      return fail(`EXPLAIN failed: ${message}`);
    }
  }

  /** Database names via SHOW DATABASES. Prod is refused (would defeat the
   * allowlist). Used only by the default-schema picker. */
  async function discoverDatabases(
    c: CommandCtx,
    name: string,
  ): Promise<{ dbs: string[] } | { error: string }> {
    const prepared = await prepare(name, c.cwd, c.isProjectTrusted());
    if ("error" in prepared) return { error: prepared.error };
    if (prepared.policy.kind === "allowlist") {
      return {
        error: "cannot enumerate databases on a prod connection; set a default schema by hand",
      };
    }
    try {
      const result = await runner(
        prepared.conn,
        prepared.password,
        "SHOW DATABASES",
        {},
        prepared.tunnel,
      );
      const dbs: string[] = [];
      for (const row of result.rows) {
        if (typeof row !== "object" || row === null) continue;
        const first = Object.values(row as Record<string, unknown>)[0];
        if (typeof first === "string" && first !== "") dbs.push(first);
      }
      return { dbs };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Persists the choice: a real name becomes `schema`; {@link SCHEMA_NONE}
   * records a deliberate schema-less choice; Esc leaves it to ask again next time. */
  async function schemaPickerFlow(c: CommandCtx, name: string): Promise<void> {
    const found = await discoverDatabases(c, name);
    if ("error" in found) return c.ui.notify(found.error, "error");
    const values = [...orderSchemas(found.dbs), SCHEMA_NONE];
    const picked = await centeredBoard<string | undefined>(
      c,
      (done) => createSchemaBoard(values, getSelectListTheme(), done),
      { title: `Default schema for ${name}`, legend: SCHEMA_BOARD_LEGEND },
    );
    if (picked === undefined) {
      return c.ui.notify(`'${name}' left schema-less; you'll be asked again next time.`, "info");
    }

    const config = loadConfig(c);
    if (config === undefined) return;
    const conn = getConnection(config, name);
    if (conn === undefined) return c.ui.notify(`'${name}' is no longer configured.`, "error");

    const next: Connection = { ...conn };
    delete next.schema;
    delete next.noDefaultSchema;
    if (picked === SCHEMA_NONE) {
      next.noDefaultSchema = true;
      writeConfig({ ...config, connections: { ...config.connections, [name]: next } });
      return c.ui.notify(`'${name}' set to no default schema.`, "info");
    }
    next.schema = picked;
    writeConfig({ ...config, connections: { ...config.connections, [name]: next } });
    c.ui.notify(`Default schema for '${name}' set to '${picked}'.`, "info");
  }

  /** dev/test only, and only with an interactive UI. */
  async function maybePromptDefaultSchema(c: CommandCtx, name: string): Promise<void> {
    if (!c.hasUI) return;
    let config: Config;
    try {
      config = readConfig();
    } catch {
      return; // a broken config is surfaced by the op itself
    }
    const conn = config.connections?.[name];
    if (conn === undefined || conn.schema !== undefined || conn.noDefaultSchema === true) return;
    const env = envOf(name);
    if (env === undefined || env === "prod") return;
    await schemaPickerFlow(c, name);
  }

  pi.registerTool({
    ...toolCardRenderers("mysql", mysqlCardSpec),
    name: "mysql",
    label: "MySQL (read-only)",
    description:
      "Run read-only SQL against configured MySQL connections. Only SELECT/SHOW/DESCRIBE/EXPLAIN are permitted; " +
      "writes and DDL are refused. dev-* and test-* connections are available; prod-* connections are refused " +
      "unless a human has unlocked them. Use op:'connections' to see what is available.",
    parameters: Type.Object({
      op: Type.Union(
        [
          Type.Literal("connections"),
          Type.Literal("schema"),
          Type.Literal("query"),
          Type.Literal("explain"),
          Type.Literal("explainAnalyze"),
        ],
        {
          description:
            "connections: list available. schema: list tables or describe one. query: run read-only SQL. " +
            "explain: estimated cost tree for a SELECT. explainAnalyze: run the SELECT and show actual-vs-estimated rows.",
        },
      ),
      conn: Type.Optional(Type.String({ description: "Connection name, e.g. 'dev-acme'." })),
      table: Type.Optional(
        Type.String({ description: "Table name for op:'schema'. Omit to list tables." }),
      ),
      sql: Type.Optional(
        Type.String({ description: "Read-only SQL for op:'query'/'explain'/'explainAnalyze'." }),
      ),
      rowLimit: Type.Optional(
        Type.Integer({ description: "Max rows (default 1000, hard cap 10000)." }),
      ),
      timeoutMs: Type.Optional(
        Type.Integer({ description: "Query timeout ms (default 30000, hard cap 120000)." }),
      ),
      acceptCost: Type.Optional(
        Type.Boolean({
          description:
            "For op:'query' and op:'explainAnalyze' (both of which run the SELECT): run even if the cost-budget EXPLAIN estimate exceeds the configured threshold. Ignored when no budget is set.",
        }),
      ),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<ToolResult> {
      const { op, conn: name, table, sql, rowLimit, timeoutMs, acceptCost } = params;
      // Esc kills an in-flight query: the runner destroys the connection/tunnel on abort.
      const options: QueryOptions = { rowLimit, timeoutMs, signal };
      warnProfile = (message): void => ctx.ui.notify(message, "warning");

      if (op === "connections") {
        let config: Config;
        try {
          config = readConfig();
        } catch (error) {
          return fail(error instanceof ConfigError ? error.message : String(error));
        }
        const settings = readMysqlSettings(config, warnProfile, ctx.cwd, ctx.isProjectTrusted());
        if (!settings.ok) return fail(settings.reason);
        const allowlist = settings.settings.connections;
        const rows = Object.entries(config.connections ?? {})
          .map(([n, c]) => ({ name: n, env: envOf(n), host: c.host, schema: c.schema }))
          .filter((r) => r.env !== undefined)
          // Prod is not advertised unless it is currently unlocked.
          .filter((r) => r.env !== "prod" || grants.has(r.name))
          // A profile allowlist, when set, hides connections outside it.
          .filter((r) => allowlist === undefined || allowlist.includes(r.name));
        if (rows.length === 0) return ok("No usable connections. A human can add one from /mysql.");
        return ok(JSON.stringify(rows, null, 2));
      }

      if (name === undefined || name === "") return fail("'conn' is required");

      await maybePromptDefaultSchema(ctx as unknown as CommandCtx, name);

      if (op === "schema") {
        if (table === undefined || table === "") {
          const prepared = await prepare(name, ctx.cwd, ctx.isProjectTrusted());
          if ("error" in prepared) return fail(prepared.error);
          // On prod, report what may be touched (the allowlist) instead of what exists.
          if (prepared.policy.kind === "allowlist") {
            return ok(JSON.stringify({ allowlistedTables: prepared.policy.allow }, null, 2));
          }
          const listing = prepared.conn.schema === undefined ? "SHOW DATABASES" : "SHOW TABLES";
          return runGated(name, listing, "schema", options, ctx.cwd, ctx.isProjectTrusted());
        }
        // Validated directly rather than parsed out of DESCRIBE: the parser reports
        // no table for DESCRIBE, so there would be nothing to check against the allowlist.
        if (!isPlainIdent(table)) return fail(`'${table}' is not a valid table name`);
        const prepared = await prepare(name, ctx.cwd, ctx.isProjectTrusted());
        if ("error" in prepared) return fail(prepared.error);
        if (prepared.policy.kind === "allowlist" && !isAllowed(table, prepared.policy.allow)) {
          const reason = `table '${table}' is not in the prod allowlist`;
          audit({ conn: name, op: "schema", sql: `DESCRIBE ${table}`, verdict: "refuse", reason });
          return fail(`Refused: ${reason}`);
        }
        // Allowlisted and validated: this SQL is ours, not the model's (see runGated's policyOverride note).
        const checked: Policy = { kind: "open", deny: [] };
        return runGated(
          name,
          `DESCRIBE ${quoteIdent(table)}`,
          "schema",
          options,
          ctx.cwd,
          ctx.isProjectTrusted(),
          checked,
        );
      }

      if (op === "explain" || op === "explainAnalyze") {
        if (sql === undefined || sql === "") return fail(`'sql' is required for op:'${op}'`);
        return runExplain(
          name,
          sql,
          op === "explainAnalyze",
          options,
          ctx.cwd,
          ctx.isProjectTrusted(),
          acceptCost === true,
        );
      }

      if (sql === undefined || sql === "") return fail("'sql' is required for op:'query'");
      return runGated(
        name,
        sql,
        "query",
        options,
        ctx.cwd,
        ctx.isProjectTrusted(),
        undefined,
        acceptCost === true,
      );
    },
  });

  pi.registerCommand("mysql", {
    description: "Manage MySQL connections — add, test, inspect, unlock prod",
    async handler(_args: string, ctx): Promise<void> {
      const c = ctx as unknown as CommandCtx;
      warnProfile = (message): void => c.ui.notify(message, "warning");
      // No interactive UI: show state, change nothing. Every mutation needs a human at a dialog.
      if (!c.hasUI) {
        notifyStatus(c);
        return;
      }
      await mainMenu(c);
    },
  });

  // --- picker ---------------------------------------------------------------
  // Board on Enter; leaf flows needing a real modal (addFlow's inputs, the
  // unlock/remove confirm step-ups) stay native ctx.ui.input/confirm.

  /** Session cache for hasPassword: one keyring round-trip per connection per
   * session, not per board paint. A transient store failure is never cached. */
  const pwCache = new Map<string, boolean>();

  /** Is a password stored for this connection? Never throws — a broken store
   * shows as "no password" here and is diagnosed properly on use. */
  async function hasPassword(name: string): Promise<boolean> {
    const cached = pwCache.get(name);
    if (cached !== undefined) return cached;
    try {
      const has = (await store.get(SERVICE, name)) !== undefined;
      pwCache.set(name, has);
      return has;
    } catch {
      return false;
    }
  }

  /** One connection's menu row: name, env, and what is stopping it working. */
  async function connectionLabel(name: string, conn: Connection): Promise<string> {
    const env = envOf(name);
    let state: string;
    if (!(await hasPassword(name))) state = "no password";
    else if (env === "prod") {
      state = grants.has(name)
        ? `unlocked ${Math.round(grants.remainingMs(name) / 60000)}m left`
        : "locked";
    } else state = "ready";
    return `${name}  [${env ?? "UNPREFIXED — refused"}]  ${conn.user}@${conn.host}/${conn.schema ?? "(no schema)"}  ${state}`;
  }

  /** Top-level board: every connection, then the actions that are actually
   * available. Re-mounted each loop so state (grants, config) is always fresh. */
  async function mainMenu(c: CommandCtx): Promise<void> {
    for (;;) {
      const config = loadConfig(c);
      if (config === undefined) return;
      const entries = Object.entries(config.connections ?? {});
      // Labels in parallel: each needs a keyring lookup.
      const connections: { readonly value: string; readonly label: string }[] = await Promise.all(
        entries.map(async ([name, conn]) => ({
          value: name,
          label: await connectionLabel(name, conn),
        })),
      );

      const rows = mainBoardRows(connections, {
        hasProd: entries.some(([n]) => envOf(n) === "prod"),
        hasActiveGrant: grants.active().length > 0,
        keyDir: config.keyDir,
      });
      const action = await centeredBoard<MysqlAction | undefined>(
        c,
        (done) => createMysqlBoard(rows, getSelectListTheme(), done),
        { title: "MySQL connections", legend: MAIN_BOARD_LEGEND },
      );
      if (action === undefined || action.kind === "done") return;
      if (action.kind === "add") {
        await addFlow(c, config);
        continue;
      }
      if (action.kind === "import") {
        await importFlow(c, config);
        continue;
      }
      if (action.kind === "keyDir") {
        await keyDirFlow(c, config);
        continue;
      }
      if (action.kind === "lockAll") {
        grants.clear();
        c.ui.notify("All prod grants revoked.", "info");
        continue;
      }
      if (action.kind === "prodTables") {
        await prodTablesFlow(c, config);
        continue;
      }
      await connectionMenu(c, action.name);
    }
  }

  /** One connection's drill-in board: the actions that make sense for its env
   * and current state. */
  async function connectionMenu(c: CommandCtx, name: string): Promise<void> {
    for (;;) {
      const config = loadConfig(c);
      if (config === undefined) return;
      const conn = getConnection(config, name);
      if (conn === undefined) return; // removed under us
      const env = envOf(name);

      const rows = connectionBoardRows({
        isProd: env === "prod",
        unlocked: grants.has(name),
        schemaLabel: `${SET_SCHEMA}: ${conn.schema ?? "(none)"}`,
      });
      const action = await centeredBoard<ConnAction | undefined>(
        c,
        (done) => createConnectionBoard(rows, getSelectListTheme(), done),
        {
          title: `${name} — ${conn.user}@${conn.host}:${conn.port}/${conn.schema ?? "(no schema)"}`,
          legend: CONNECTION_BOARD_LEGEND,
        },
      );
      if (action === undefined || action.kind === "back") return;

      switch (action.kind) {
        case "test": {
          await testFlow(c, name);
          break;
        }
        case "tables": {
          await tablesFlow(c, name);
          break;
        }
        case "setPassword": {
          const password = await c.ui.input(`Password for ${name} (typed visibly)`, "");
          if (password === undefined || password === "") {
            c.ui.notify("Cancelled.", "info");
            break;
          }
          try {
            await store.set(SERVICE, name, password);
            pwCache.set(name, true);
            c.ui.notify(`Password stored for ${name}.`, "info");
          } catch (error) {
            c.ui.notify(error instanceof Error ? error.message : String(error), "error");
          }
          break;
        }
        case "setSchema": {
          await schemaPickerFlow(c, name);
          break;
        }
        case "unlock": {
          await unlockFlow(c, config, name);
          break;
        }
        case "lock": {
          grants.revoke(name);
          c.ui.notify(`'${name}' locked.`, "info");
          break;
        }
        case "remove": {
          const sure = await c.ui.confirm(
            "Remove connection",
            `Delete '${name}' and its stored password?`,
          );
          if (!sure) {
            c.ui.notify("Cancelled.", "info");
            break;
          }
          const connections = { ...config.connections };
          delete connections[name];
          writeConfig({ ...config, connections });
          pwCache.delete(name);
          try {
            await store.delete(SERVICE, name);
            // Best-effort: drop the SSH password too, if one was ever stored.
            await store.delete(SERVICE, sshAccount(name));
          } catch {
            c.ui.notify(
              `Removed '${name}' from config, but its stored password could not be deleted.`,
              "warning",
            );
            return;
          }
          c.ui.notify(`Removed '${name}'.`, "info");
          return;
        }
        default:
          return;
      }
    }
  }

  /** Add wizard. Asks for the environment first and composes the name as
   * `<env>-<org>`, so the mandatory prefix can't be typo'd. */
  async function addFlow(c: CommandCtx, config: Config): Promise<void> {
    const envChoice = await c.ui.select("Add connection — environment?", [
      ENV_DEV,
      ENV_TEST,
      ENV_PROD,
      CANCEL,
    ]);
    if (envChoice === undefined || envChoice === CANCEL) return;
    const env: Env = envChoice === ENV_DEV ? "dev" : envChoice === ENV_TEST ? "test" : "prod";

    const org = await c.ui.input(`Organisation (name becomes "${env}-<org>")`, "acme");
    if (org === undefined || org.trim() === "") return c.ui.notify("Cancelled.", "info");
    const name = `${env}-${org.trim()}`;
    if (getConnection(config, name) !== undefined) {
      return c.ui.notify(`'${name}' already exists. Remove it first to re-add.`, "error");
    }

    // SSH tunnel (optional). Blank host = direct connection; a given host needs a
    // key file OR a password, the password going to the credential store, never disk.
    let ssh: Connection["ssh"];
    let sshPassword: string | undefined;
    const sshHostRaw = await c.ui.input(
      `SSH tunnel host for ${name} (ip[:port], blank = none)`,
      "",
    );
    if (sshHostRaw === undefined) return c.ui.notify("Cancelled.", "info");
    const sshHost = sshHostRaw.trim();
    if (sshHost !== "") {
      const sshUserRaw = await c.ui.input(`SSH user for ${name}`, "");
      if (sshUserRaw === undefined) return c.ui.notify("Cancelled.", "info");
      const sshUser = sshUserRaw.trim();

      const sshKeyRaw = await c.ui.input(`SSH key file for ${name} (blank to use a password)`, "");
      if (sshKeyRaw === undefined) return c.ui.notify("Cancelled.", "info");
      const sshKeyFile = sshKeyRaw.trim();
      if (sshKeyFile === "") {
        const pw = await c.ui.input(`SSH password for ${name} (typed visibly)`, "");
        if (pw === undefined || pw === "")
          return c.ui.notify("Cancelled — SSH needs a key file or a password.", "info");
        sshPassword = pw;
      }

      ssh = {
        host: sshHost,
        ...(sshUser !== "" ? { user: sshUser } : {}),
        ...(sshKeyFile !== "" ? { keyFile: sshKeyFile } : {}),
      };
    }

    const host = await c.ui.input(`MySQL host for ${name}`, "db.example.com");
    if (host === undefined || host.trim() === "") return c.ui.notify("Cancelled.", "info");

    const portRaw = await c.ui.input(`Port for ${name}`, "3306");
    const port = Number.parseInt(
      portRaw === undefined || portRaw.trim() === "" ? "3306" : portRaw,
      10,
    );
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return c.ui.notify("Invalid port.", "error");

    const user = await c.ui.input(`User for ${name}`, "readonly");
    if (user === undefined || user.trim() === "") return c.ui.notify("Cancelled.", "info");

    // Pi's input dialog has no masked mode, so this is typed in the clear.
    const password = await c.ui.input(`Password for ${name} (typed visibly)`, "");
    if (password === undefined || password === "") return c.ui.notify("Cancelled.", "info");

    // Blank means no default database: schema-less, discovered via op:'schema'.
    const schemaRaw = await c.ui.input(`Schema/database for ${name} (blank = none)`, "");
    if (schemaRaw === undefined) return c.ui.notify("Cancelled.", "info");
    const schema = schemaRaw.trim();

    if (env !== "prod" && hostLooksProd(host)) {
      const proceed = await c.ui.confirm(
        "Host looks like production",
        `'${name}' is a ${env} connection but '${host}' looks like a production host.\n` +
          `Queries to it will be REFUSED. Save anyway?`,
      );
      if (!proceed) return c.ui.notify("Cancelled.", "info");
    }

    let tunnel = "";
    if (ssh !== undefined) {
      const auth =
        sshPassword !== undefined
          ? " (password)"
          : ssh.keyFile !== undefined
            ? ` (key ${ssh.keyFile})`
            : "";
      tunnel = `\n  via SSH ${ssh.host}${auth}`;
    }
    const schemaLabel = schema === "" ? "(no schema)" : schema;
    const confirmed = await c.ui.confirm(
      "Save connection?",
      `${name}\n  ${user.trim()}@${host.trim()}:${port}/${schemaLabel}${tunnel}\n\n` +
        (env === "prod"
          ? "Production: stays locked until you unlock it, and only allowlisted tables are readable."
          : "dev/test: the agent may read this freely."),
    );
    if (!confirmed) return c.ui.notify("Cancelled — nothing saved.", "info");

    try {
      await store.set(SERVICE, name, password);
      pwCache.set(name, true);
      if (sshPassword !== undefined) await store.set(SERVICE, sshAccount(name), sshPassword);
    } catch (error) {
      return c.ui.notify(error instanceof Error ? error.message : String(error), "error");
    }
    const conn: Connection = {
      host: host.trim(),
      port,
      user: user.trim(),
      ...(schema !== "" ? { schema } : {}),
      ...(ssh !== undefined ? { ssh } : {}),
    };
    writeConfig({ ...config, connections: { ...config.connections, [name]: conn } });
    c.ui.notify(`Saved '${name}'. Password stored in the credential store.`, "info");

    if (await c.ui.confirm("Test it now?", `Connect to ${name} and run SELECT 1?`))
      await testFlow(c, name);
  }

  /** The merge is previewed (pure) so the confirm shows what will be added and
   * skipped; only on confirm is the config written. */
  async function importFlow(c: CommandCtx, config: Config): Promise<void> {
    const source = await c.ui.select("Import connections from?", [IMPORT_XML, IMPORT_KV, CANCEL]);
    if (source === undefined || source === CANCEL) return;

    let imported: ImportedConnection[];
    if (source === IMPORT_XML) {
      const raw = await c.ui.input(
        "Path to connections.xml (~ and spaces are fine) — or paste the XML itself",
        "~/connections.xml",
      );
      if (raw === undefined || raw.trim() === "") return c.ui.notify("Cancelled.", "info");
      const body = raw.trim();
      // A Workbench export carries the <?xml declaration or the struct marker,
      // so a pasted body is never mistaken for a filesystem path.
      const looksXml =
        body.startsWith("<?xml") || body.includes('struct-name="db.mgmt.Connection"');
      let xml: string;
      if (looksXml) {
        xml = body;
      } else {
        try {
          xml = readFileSync(expandTilde(body), "utf8");
        } catch (error) {
          return c.ui.notify(
            `Could not read ${body}: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
        }
      }
      imported = parseWorkbenchXml(xml);
    } else {
      const text = await c.ui.input("Paste JDBC url / key=value / JSON", "");
      if (text === undefined || text.trim() === "") return c.ui.notify("Cancelled.", "info");
      try {
        imported = parseJdbcText(text);
      } catch (error) {
        return c.ui.notify(
          `Could not parse input: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    }

    if (imported.length === 0) return c.ui.notify("No connections found in that source.", "info");

    const keyDir = config.keyDir === undefined ? undefined : expandTilde(config.keyDir);
    const exists = (path: string): boolean => {
      try {
        return existsSync(expandTilde(path));
      } catch {
        return false;
      }
    };
    const preview = mergeImport(config, imported, keyDir, exists);

    if (preview.added.length === 0) {
      const why =
        preview.skippedDuplicate.length > 0
          ? `all ${preview.skippedDuplicate.length} already exist by name`
          : "none were importable";
      return c.ui.notify(`Nothing to import — ${why}.`, "info");
    }

    const lines = preview.added.map((name) => {
      const conn = imported.find((ic) => ic.name === name);
      const tag = envOf(name) ?? "no env prefix — refused until renamed dev-/test-/prod-*";
      const where =
        conn === undefined
          ? ""
          : `  ${conn.user}@${conn.host}:${conn.port}/${conn.schema === "" ? "(no schema)" : conn.schema}`;
      const ssh = conn !== undefined && conn.ssh !== undefined ? `  [ssh ${conn.ssh.host}]` : "";
      return `${name}  [${tag}]${where}${ssh}`;
    });
    const skipped: string[] = [];
    if (preview.skippedDuplicate.length > 0) {
      skipped.push(
        `Skipping ${preview.skippedDuplicate.length} duplicate name(s): ${preview.skippedDuplicate.join(", ")}`,
      );
    }
    if (preview.skippedInvalid.length > 0) {
      skipped.push(
        `Skipping ${preview.skippedInvalid.length} unusable: ${preview.skippedInvalid.map((s) => s.name).join(", ")}`,
      );
    }

    const message = [`Add ${preview.added.length} connection(s):`, ...lines, ...skipped].join("\n");
    if (!(await c.ui.confirm("Import connections?", message)))
      return c.ui.notify("Cancelled — nothing imported.", "info");

    writeConfig(preview.config);

    // Passwords (JDBC only) go to the credential store, never to the config.
    let stored = 0;
    const pwFailures: string[] = [];
    for (const name of preview.added) {
      const password = imported.find((x) => x.name === name)?.password;
      if (password === undefined || password === "") continue;
      try {
        await store.set(SERVICE, name, password);
        pwCache.set(name, true);
        stored += 1;
      } catch {
        pwFailures.push(name);
      }
    }

    const parts = [`Imported ${preview.added.length} connection(s).`];
    if (stored > 0) parts.push(`Stored ${stored} password(s) in the credential store.`);
    if (preview.skippedDuplicate.length > 0)
      parts.push(`Skipped ${preview.skippedDuplicate.length} duplicate(s).`);
    if (preview.skippedInvalid.length > 0)
      parts.push(`Skipped ${preview.skippedInvalid.length} unusable.`);
    if (pwFailures.length > 0)
      parts.push(`Could not store password for: ${pwFailures.join(", ")}.`);
    c.ui.notify(parts.join(" "), pwFailures.length > 0 ? "warning" : "info");
  }

  /** The cancel row's signal destroys the mysql2 connection (and SSH tunnel),
   * killing the work immediately instead of waiting out a timeout. */
  async function cancellableFlow<T>(
    c: CommandCtx,
    label: string,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<{ kind: "ok"; value: T } | { kind: "cancelled" } | { kind: "error"; error: unknown }> {
    const controller = new AbortController();
    const flow = run(controller.signal).then(
      (value) => ({ kind: "ok", value }) as const,
      (error: unknown) => ({ kind: "error", error }) as const,
    );
    if (!c.hasUI) return flow;
    let closeBoard: ((result: "settled" | "cancel" | undefined) => void) | undefined;
    const board = c.ui.custom<"settled" | "cancel" | undefined>(
      (_tui, _theme, _keybindings, done) => {
        closeBoard = done;
        const list = new SelectList(
          [{ value: "cancel", label }],
          1,
          getSelectListTheme(),
          BOARD_LAYOUT,
        );
        list.onSelect = (): void => done("cancel");
        list.onCancel = (): void => done("cancel");
        return boardWithSeparator(list);
      },
      { overlay: false },
    );
    const first = await Promise.race([
      flow.then(() => "flow" as const),
      board.then((b) => (b === "settled" ? ("flow" as const) : ("cancel" as const))),
    ]);
    if (first === "cancel") {
      controller.abort();
      await flow; // settles promptly: abort destroys the connection
      return { kind: "cancelled" };
    }
    closeBoard?.("settled");
    await board.then(
      () => undefined,
      () => undefined,
    );
    return await flow;
  }

  /** Connect and run SELECT 1, reporting failures in the caller's own terms. */
  async function testFlow(c: CommandCtx, name: string): Promise<void> {
    const prepared = await prepare(name, c.cwd, c.isProjectTrusted());
    if ("error" in prepared) return c.ui.notify(prepared.error, "error");
    const outcome = await cancellableFlow(c, `Testing '${name}' — enter/esc to cancel`, (signal) =>
      runner(prepared.conn, prepared.password, "SELECT 1", { signal }, prepared.tunnel),
    );
    if (outcome.kind === "cancelled") return c.ui.notify(`Test of '${name}' cancelled.`, "info");
    if (outcome.kind === "error") {
      const { error } = outcome;
      return c.ui.notify(
        `'${name}' failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
    c.ui.notify(`'${name}' OK.`, "info");
  }

  /** List the connection's tables, marking which the agent may actually read. */
  async function tablesFlow(c: CommandCtx, name: string): Promise<void> {
    const prepared = await prepare(name, c.cwd, c.isProjectTrusted());
    if ("error" in prepared) return c.ui.notify(prepared.error, "error");
    const outcome = await cancellableFlow(
      c,
      `Listing tables on '${name}' — enter/esc to cancel`,
      (signal) =>
        runner(prepared.conn, prepared.password, "SHOW TABLES", { signal }, prepared.tunnel),
    );
    if (outcome.kind === "cancelled") {
      return c.ui.notify(`Table listing on '${name}' cancelled.`, "info");
    }
    if (outcome.kind === "error") {
      const { error } = outcome;
      return c.ui.notify(
        `Could not list tables: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
    const names: string[] = outcome.value.rows
      .map((r) => (typeof r === "object" && r !== null ? Object.values(r)[0] : undefined))
      .filter((v): v is string => typeof v === "string");
    if (names.length === 0) return c.ui.notify(`'${name}' has no tables.`, "info");
    const policy = prepared.policy;
    if (policy.kind === "open") {
      return c.ui.notify(
        `${name} — ${names.length} table(s), all readable:\n${names.join("\n")}`,
        "info",
      );
    }
    const lines = names.map(
      (t) => `${isAllowed(t, policy.allow) ? " allowed" : " blocked"}  ${t}`,
    );
    c.ui.notify(`${name} — allowlist status:\n${lines.join("\n")}`, "info");
  }

  /** Prod unlock. The confirm is the second gate: the model cannot answer a UI
   * dialog and cannot reach this command at all. */
  async function unlockFlow(c: CommandCtx, config: Config, name: string): Promise<void> {
    const policy = policyFor(config, name, "prod");
    const count = policy.kind === "allowlist" ? policy.allow.length : 0;
    if (count === 0) {
      return c.ui.notify(
        `'${name}' has no allowlisted tables, so every query would be refused.\n` +
          `Add tables via "${PROD_TABLES}" on the main menu first.`,
        "error",
      );
    }
    const sure = await c.ui.confirm(
      "Unlock production?",
      `Grant the agent read-only access to '${name}' for 30 minutes.\n` +
        `${count} allowlisted table(s). This data may include PII/PHI, and rows the agent reads are sent to the model.\n` +
        `Continue?`,
    );
    if (!sure) return c.ui.notify("Cancelled — prod stays locked.", "info");
    grants.grant(name);
    c.ui.notify(`'${name}' unlocked for 30 minutes.`, "warning");
  }

  /** Curate the shared prod table allowlist. Everything starts blocked. */
  async function prodTablesFlow(c: CommandCtx, config: Config): Promise<void> {
    for (;;) {
      const current = config.prod?.tables ?? [];
      const options = [...current.map((t, i) => `${i + 1}. ${t}`), ADD_TABLE, BACK];
      const choice = await c.ui.select(
        current.length === 0
          ? "Prod allowlist — EMPTY (every prod query is refused)"
          : `Prod allowlist — ${current.length} table(s), shared by every prod-* connection`,
        options,
      );
      if (choice === undefined || choice === BACK) return;
      if (choice === ADD_TABLE) {
        const table = await c.ui.input("Table to allow (globs like ref_* are fine)", "orders");
        if (table === undefined || table.trim() === "") continue;
        const next = { ...config, prod: { ...config.prod, tables: [...current, table.trim()] } };
        writeConfig(next);
        config = next;
        continue;
      }
      const index = /^(\d+)\. /.exec(choice)?.[1];
      if (index === undefined) continue;
      const table = current[Number(index) - 1];
      if (table === undefined) continue;
      if (
        await c.ui.confirm("Remove from allowlist?", `Block '${table}' on every prod connection?`)
      ) {
        const next = {
          ...config,
          prod: { ...config.prod, tables: current.filter((t) => t !== table) },
        };
        writeConfig(next);
        config = next;
      }
    }
  }
}
