/**
 * jardopi-mysql — read-only MySQL access for the agent (L2: one tool).
 *
 * dev/test are usable freely; prod is refused unless the human has unlocked one
 * connection, in-session, with a TTL. The tool can never unlock, widen, or
 * configure anything — every mutation lives behind `/mysql`, whose handlers run
 * in `AgentSession.prompt()` (the path for text a human submits) and are
 * therefore unreachable by the model.
 *
 * Read-only rests on five independent layers; see gate.ts and db.ts for the
 * details and for why none of them is redundant. The DB users are read-write and
 * a SELECT-only user is not obtainable, so these layers are the only boundary
 * that exists — permanently.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  boardWithSeparator,
  boundTheme,
  type Fg,
  linesComponent,
  mountBoard,
} from "../../core/index.ts";
import {
  describeCall,
  opOf,
  renderCallLine,
  renderResultCard,
  resultText,
  type MysqlCardInput,
} from "./render.ts";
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
import type { CredentialStore } from "./credentials.ts";
import { CredentialStoreUnavailableError, keyringStore } from "./credentials.ts";
import type { ImportedConnection } from "./import.ts";
import { mergeImport, parseJdbcText, parseWorkbenchXml, resolveKeyFile } from "./import.ts";
import type { TunnelAuth } from "./tunnel.ts";
import { splitSshHost } from "./tunnel.ts";
import type { QueryOptions, Runner } from "./db.ts";
import { liveRunner } from "./db.ts";
import type { Env, GateContext, ParseFn, ParsedStatement, Policy } from "./gate.ts";
import { checkSql, envOf, hostLooksProd, isAllowed } from "./gate.ts";
import {
  costBudgetMessage,
  explainRowCeiling,
  extractPlanText,
  parseExplainTree,
  renderCostTree,
} from "./explain.ts";

/** Credential-store service name. Also the keyring "service" for every entry. */
const SERVICE = "jardopi-mysql";

/** Credential-store account for a connection's optional SSH password, kept
 * distinct from its MySQL password (keyed by the bare connection name). Used by
 * the tunnelling path (tunnel.ts) when the connection carries `ssh:` metadata;
 * the SSH secret, like the SSH metadata, never touches disk. */
function sshAccount(name: string): string {
  return `${name}#ssh`;
}

/**
 * Menu labels. Exported because the tests select by the exact string the user
 * sees — a test that clicks a label the UI does not render is a test of nothing.
 */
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

/** What the `/mysql` handler needs from ctx. Mirrors jardopi-permissions.
 * `custom` mounts a Convention-A board (`{ overlay: false }` → anchored in place
 * of the editor, like native `/model`); the factory's tui/theme/keybindings args
 * are unused here, so they are typed `unknown` rather than pulling in host UI types. */
interface CommandCtx {
  cwd: string;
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

let cachedParse: ParseFn | undefined;

/**
 * Load node-sql-parser lazily (L7) and adapt it to the gate's plain-data shape.
 * The package is CommonJS, so the constructor may arrive under `default`.
 */
async function getParse(): Promise<ParseFn> {
  if (cachedParse !== undefined) return cachedParse;
  const mod = (await import("node-sql-parser")) as unknown as ParserModule & {
    default?: ParserModule;
  };
  const ParserCtor = mod.Parser ?? mod.default?.Parser;
  if (ParserCtor === undefined) throw new Error("node-sql-parser: Parser constructor not found");
  const parser = new ParserCtor();
  cachedParse = (sql: string): Omit<ParsedStatement, "blanked"> => {
    const result = parser.parse(sql, { database: "mysql" });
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
  return cachedParse;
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

/** Order discovered database names for the picker: user schemas first (in the
 * order the server returned them), the four system schemas last. Matching is
 * case-insensitive, since database-name case sensitivity is filesystem-dependent. */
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

/** Resolve a connection to (env, config entry), refusing anything unrecognised. */
function resolve(
  config: Config,
  name: string,
): { readonly env: Env; readonly conn: Connection } | { readonly error: string } {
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
  return { env, conn };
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
//
// `/mysql` renders a board on Enter — a jardopi `SelectList` floated over the
// transcript in a centered frame (T-346) via `mountBoard(height:"centered")`,
// which owns the frame title and the key legend. Enter is the primary action on
// the highlighted row, Esc dismisses. The security surface is untouched: this
// reshapes rendering/input only. The one exception is the in-flight cancel board
// (`cancellableFlow`), which stays anchored — it is a transient cancel affordance
// racing a query, not a standing picker.

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  // Roomy enough that a connection's `name [env] user@host/schema state` row
  // reads whole in the wider centered frame.
  maxPrimaryColumnWidth: 72,
};

/** Key legend for the top-level connections board (drawn on the frame footer). */
const MAIN_BOARD_LEGEND = "↑↓ move · enter open · esc close";
/** Key legend for a connection's drill-in board. */
const CONNECTION_BOARD_LEGEND = "↑↓ move · enter select · esc back";
/** Key legend for the default-schema picker board. */
const SCHEMA_BOARD_LEGEND = "↑↓ move · enter pick · esc cancel";

/**
 * Mount a mysql picker as a centered floating card (T-346). `c` is the real
 * `ExtensionContext` at runtime (the `/mysql` handler narrows it to
 * {@link CommandCtx} for the security surface); `mountBoard` needs the full `ui`
 * type, which the narrow view does not carry — hence the checked double cast.
 */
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

/** A board row: what the user sees, plus the typed action Enter performs.
 * Carrying a real action per row replaces the old `"${n}. label"` + regex hack. */
interface BoardRow<A> {
  readonly item: SelectItem;
  readonly action: A;
}

/** Label for the SSH-key-directory row: the setting name and its current value. */
export function keyDirLabel(keyDir: string | undefined): string {
  return `${KEY_DIR}: ${keyDir ?? "(not set)"}`;
}

/**
 * Top-level board rows: one per connection (label = {@link connectionLabel}),
 * then `ADD`, `IMPORT`, the SSH-key-directory setting, `PROD_TABLES` (only when
 * a prod connection exists), `LOCK_ALL` (only while a grant is active), and the
 * exit row — the same conditions the native menu applied
 * (`entries.some(env==="prod")`, `grants.active()`).
 */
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

/**
 * A connection's drill-in rows: Test/Tables/Set-password, then Unlock-or-Lock
 * (prod only, mirroring its grant state), Remove, and Back — the exact rows the
 * native `connectionMenu` offered, now carried as typed actions.
 */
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
  // The default-schema picker enumerates databases via SHOW DATABASES — never
  // offered on prod, where that would defeat the allowlist that keeps other
  // databases out of reach.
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

/**
 * The top-level board component: a `SelectList` whose Enter resolves the
 * highlighted row's typed action and whose Esc resolves `undefined`. `listTheme`
 * is injected so tests drive it without an initialized theme.
 */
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

/**
 * A connection's drill-in board: a `SelectList` whose Enter resolves the row's
 * action and whose Esc resolves `undefined`. The connection title now rides the
 * centered frame's top rule (see {@link centeredBoard}), so the list stands bare.
 */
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

/**
 * The default-schema picker board: a `SelectList` of database names whose Enter
 * resolves the chosen value (a schema name or {@link SCHEMA_NONE}) and whose Esc
 * resolves `undefined`. The title rides the centered frame's top rule, so the
 * list stands bare — same shape as {@link createConnectionBoard}, rows carrying
 * plain string values.
 */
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

export default function jardopiMysql(pi: ExtensionAPI, deps: Deps = {}): void {
  const store = deps.store ?? keyringStore();
  const runner = deps.runner ?? liveRunner;
  const now = deps.now ?? ((): number => Date.now());
  const grants = new Grants(now);

  // Latest UI notifier, captured at each tool call / command entry so the
  // defensive profile read (readMysqlSettings) can warn the user about a mistyped
  // profile.mysql setting even though `prepare` has no ctx of its own. The
  // warning is deduped once per session inside readMysqlSettings, so a stale
  // capture only ever repeats a benign, identical, same-session notice.
  let warnProfile: (message: string) => void = noopNotify;

  /** Everything the query path needs, or a refusal. Shared by `query`/`schema`. */
  async function prepare(name: string): Promise<
    | {
        readonly env: Env;
        readonly conn: Connection;
        readonly policy: Policy;
        readonly password: string;
        readonly gate: GateContext;
        readonly costBudgetRows: number | undefined;
        /** SSH bastion auth when the connection carries `ssh:` metadata —
         * every runner call must pass this through, or a tunnelled connection
         * silently degrades to the direct connect that EHOSTUNREACHes. */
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

    // Profile-first settings: cost budget + connection allowlist. A
    // malformed profile.mysql block fails closed here — DB access disabled — and
    // never invalidates the whole profile (see readMysqlSettings).
    const settings = readMysqlSettings(config, warnProfile);
    if (!settings.ok) return { error: settings.reason };

    const resolved = resolve(config, name);
    if ("error" in resolved) return { error: resolved.error };
    const { env, conn } = resolved;

    // Connection allowlist from the profile, when set: a connection not named
    // there is refused whatever mysql.json holds. An unset allowlist (undefined)
    // leaves every configured connection usable.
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

    // Tunnel auth for an ssh-carrying connection: split the Workbench-style
    // `host[:port]`, resolve the key against keyDir, and fetch the optional
    // keychain SSH password. A store failure here is NOT fatal — key or agent
    // auth may still carry the tunnel.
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
      gate: { env, schemas: schemasFor(conn) },
      costBudgetRows: settings.settings.costBudgetRows,
      tunnel,
    };
  }

  /**
   * Run gated SQL.
   *
   * `policyOverride` exists for exactly one caller: `op:'schema'` on prod, which
   * has already checked its table against the allowlist by hand and then builds
   * the SQL itself from a validated identifier. Without it, the gate's
   * "DESCRIBE cannot be table-checked on prod" rule — which is correct for
   * agent-supplied SQL — would refuse our own already-checked query.
   *
   * It must NEVER be passed for SQL that originated from the model.
   */
  async function runGated(
    name: string,
    sql: string,
    op: string,
    options: QueryOptions,
    policyOverride?: Policy,
    acceptCost = false,
  ): Promise<ToolResult> {
    const prepared = await prepare(name);
    if ("error" in prepared) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: prepared.error });
      return fail(prepared.error);
    }
    const { conn, password, gate } = prepared;
    const policy = policyOverride ?? prepared.policy;

    const parse = await getParse();
    const verdict = checkSql(sql, gate, policy, parse);
    if (!verdict.ok) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: verdict.reason });
      return fail(`Refused: ${verdict.reason}`);
    }

    // Cost-budget gate (op:'query' only, opt-in via config). A cheap
    // EXPLAIN before the real run refuses an over-budget query — a full-table
    // scan caught pre-run — unless the caller explicitly accepted the cost.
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

  /**
   * Cost-budget pre-flight, shared by `op:query` and `op:explainAnalyze`
   * (both execute the SELECT). Opt-in via config `costBudgetRows`: run a cheap
   * `EXPLAIN` and return a refusal message when the estimated rows examined — the
   * PRODUCT of the per-step estimates, so a runaway nested-loop join is caught —
   * exceeds the budget, else `undefined`. A disabled budget or a failed EXPLAIN
   * both return `undefined` — the real query then runs unchanged, so this can
   * only ever refuse, never mask a query's own error behind an EXPLAIN failure.
   */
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
      // rowProduct (the join total), not the largest single step, is the figure
      // gated: a 1000x1000 join estimates ~1M examined while every step is small.
      return ceiling.rowProduct > budget ? costBudgetMessage(ceiling, budget) : undefined;
    } catch {
      // EXPLAIN failed (unsupported syntax, transient error): don't block the
      // real query on the pre-flight — let it run and report its own outcome.
      return undefined;
    }
  }

  /**
   * Run EXPLAIN / EXPLAIN ANALYZE for a SELECT and render a legible cost tree
   *. The inner SQL passes the full read-only gate first — EXPLAIN ANALYZE
   * executes it, and even a plain EXPLAIN must not reach a non-allowlisted table,
   * so nothing is relaxed here. Only a single SELECT is planned: the gate also
   * permits SHOW/DESCRIBE/EXPLAIN, none of which yield a meaningful plan tree.
   *
   * `op:explainAnalyze` EXECUTES the SELECT, so it runs the same cost-budget
   * pre-flight as `op:query` (a runaway plan must be caught before ANALYZE runs
   * it), honouring `acceptCost`. Plain `op:explain` (FORMAT=TREE) does not
   * execute the query, so it is never budgeted.
   */
  async function runExplain(
    name: string,
    sql: string,
    analyze: boolean,
    options: QueryOptions,
    acceptCost = false,
  ): Promise<ToolResult> {
    const op = analyze ? "explainAnalyze" : "explain";
    const prepared = await prepare(name);
    if ("error" in prepared) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: prepared.error });
      return fail(prepared.error);
    }
    const { conn, password, gate, policy } = prepared;
    const parse = await getParse();
    const verdict = checkSql(sql, gate, policy, parse);
    if (!verdict.ok) {
      audit({ conn: name, op, sql, verdict: "refuse", reason: verdict.reason });
      return fail(`Refused: ${verdict.reason}`);
    }
    const parsed = parse(sql);
    if (parsed.types.length !== 1 || parsed.types[0] !== "select") {
      return fail("EXPLAIN is only supported for a single SELECT statement here.");
    }
    // EXPLAIN ANALYZE runs the SELECT, so it is gated by the cost budget exactly
    // like op:query — refuse an over-budget plan before it executes.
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

  /** Database names a connection can see, via SHOW DATABASES. Prod is refused:
   * enumerating databases there would defeat the allowlist that keeps other
   * databases out of reach. Used only by the default-schema picker. */
  async function discoverDatabases(name: string): Promise<{ dbs: string[] } | { error: string }> {
    const prepared = await prepare(name);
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

  /**
   * Pick (or clear) a connection's default schema by choosing from SHOW
   * DATABASES in an anchored Convention-A board. Persists the choice: a
   * real name becomes the connection's `schema`; {@link SCHEMA_NONE} records a
   * deliberate schema-less connection so first-use stops asking; Esc changes
   * nothing, leaving it to be offered again next time.
   */
  async function schemaPickerFlow(c: CommandCtx, name: string): Promise<void> {
    const found = await discoverDatabases(name);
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

  /**
   * First-use hook: when a human uses a schema-less connection that has
   * not been pinned schema-less, offer the default-schema picker before the op
   * runs (the op re-reads config, so a pick takes effect immediately). dev/test
   * only — prod never enumerates databases — and only with an interactive UI.
   */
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

  /** The render-context fields the card reads (structural — the full
   * ToolRenderContext is not root-exported; mirrors jardopi-tools' RenderCtx). */
  type RenderCtx = { args: unknown; isError: boolean; isPartial: boolean };

  pi.registerTool({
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
      conn: Type.Optional(Type.String({ description: "Connection name, e.g. 'dev-cdphp'." })),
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
    // Self-frame the result as a collapsed card so a large result set never
    // lands raw in the chat body — the count lives in the header, the payload
    // behind ctrl+o (T-291).
    renderShell: "self",
    renderCall: (args: unknown, theme: Theme, context: RenderCtx): Component => {
      const fg: Fg = boundTheme(theme).fg;
      // Once settled, the result card owns the row — render nothing here.
      if (!context.isPartial) return linesComponent(() => []);
      return linesComponent(() => [renderCallLine(opOf(args), describeCall(args), fg)]);
    },
    renderResult: (
      result: AgentToolResult<unknown>,
      options: ToolRenderResultOptions,
      theme: Theme,
      context: RenderCtx,
    ): Component => {
      // Streaming/partial results stay collapsed behind the in-flight line.
      if (options.isPartial) return linesComponent(() => []);
      const fg: Fg = boundTheme(theme).fg;
      const input: MysqlCardInput = {
        op: opOf(context.args),
        text: resultText(result.content),
        isError: context.isError,
        expanded: options.expanded,
      };
      return linesComponent((width) =>
        renderResultCard(input, describeCall(context.args), width, fg),
      );
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<ToolResult> {
      const { op, conn: name, table, sql, rowLimit, timeoutMs, acceptCost } = params;
      // The host's abort signal rides along so Esc kills an in-flight query
      // (the runner destroys the connection and tunnel on abort).
      const options: QueryOptions = { rowLimit, timeoutMs, signal };
      // Capture the notifier so the defensive profile read can warn the user.
      warnProfile = (message): void => ctx.ui.notify(message, "warning");

      if (op === "connections") {
        let config: Config;
        try {
          config = readConfig();
        } catch (error) {
          return fail(error instanceof ConfigError ? error.message : String(error));
        }
        // Honour the profile allowlist / fail-closed disable in the listing too,
        // so the agent is never shown a connection it cannot actually use.
        const settings = readMysqlSettings(config, warnProfile);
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

      // First use of a schema-less connection: offer the default-schema picker
      // before the op runs (no-op unless interactive + dev/test + unpinned).
      await maybePromptDefaultSchema(ctx as unknown as CommandCtx, name);

      if (op === "schema") {
        if (table === undefined || table === "") {
          const prepared = await prepare(name);
          if ("error" in prepared) return fail(prepared.error);
          // On prod, listing every table would enumerate exactly the names the
          // allowlist exists to keep out of reach. Report what may be touched
          // instead of what exists.
          if (prepared.policy.kind === "allowlist") {
            return ok(JSON.stringify({ allowlistedTables: prepared.policy.allow }, null, 2));
          }
          // A schema-less connection has no default database to enumerate tables
          // from; list the databases the user can then target instead.
          const listing = prepared.conn.schema === undefined ? "SHOW DATABASES" : "SHOW TABLES";
          return runGated(name, listing, "schema", options);
        }
        // The table is validated directly rather than parsed out of a DESCRIBE:
        // the parser reports no table for DESCRIBE, so there would be nothing to
        // check against the prod allowlist.
        if (!isPlainIdent(table)) return fail(`'${table}' is not a valid table name`);
        const prepared = await prepare(name);
        if ("error" in prepared) return fail(prepared.error);
        if (prepared.policy.kind === "allowlist" && !isAllowed(table, prepared.policy.allow)) {
          const reason = `table '${table}' is not in the prod allowlist`;
          audit({ conn: name, op: "schema", sql: `DESCRIBE ${table}`, verdict: "refuse", reason });
          return fail(`Refused: ${reason}`);
        }
        // The table is allowlisted and the identifier is validated, so this SQL
        // is ours rather than the model's — see runGated's policyOverride note.
        const checked: Policy = { kind: "open", deny: [] };
        return runGated(name, `DESCRIBE ${quoteIdent(table)}`, "schema", options, checked);
      }

      if (op === "explain" || op === "explainAnalyze") {
        if (sql === undefined || sql === "") return fail(`'sql' is required for op:'${op}'`);
        return runExplain(name, sql, op === "explainAnalyze", options, acceptCost === true);
      }

      if (sql === undefined || sql === "") return fail("'sql' is required for op:'query'");
      return runGated(name, sql, "query", options, undefined, acceptCost === true);
    },
  });

  pi.registerCommand("mysql", {
    description: "Manage MySQL connections — add, test, inspect, unlock prod",
    async handler(_args: string, ctx): Promise<void> {
      const c = ctx as unknown as CommandCtx;
      // Capture the notifier so a defensive profile read reached from this
      // human-facing flow (e.g. test-connection) can also warn.
      warnProfile = (message): void => c.ui.notify(message, "warning");
      // No interactive UI (ssh, headless, RPC): show state, change nothing.
      // Every mutation below needs a human at a dialog, which is the whole point.
      if (!c.hasUI) {
        notifyStatus(c);
        return;
      }
      await mainMenu(c);
    },
  });

  // --- picker ---------------------------------------------------------------
  //
  // One command, a Convention-A board on Enter — the top level and each
  // connection drill-in are anchored `SelectList`s mounted via
  // `ctx.ui.custom({ overlay: false })`. The leaf flows that need a real modal —
  // `addFlow`'s inputs and the unlock/remove `ctx.ui.confirm()` step-ups — stay
  // native `ctx.ui.input`/`ctx.ui.confirm`; those are security chrome, not board
  // rendering, and the model cannot answer them.

  /** Session cache for hasPassword: one OS-keyring round-trip per connection
   * per session, not per board paint — the serial keychain reads were what made
   * `/mysql` slow to open. Updated by the set/remove flows; a transient store
   * failure is never cached. */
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
      // Labels in parallel: each needs a keyring lookup, and running them
      // serially made the board's first paint crawl on multi-connection setups.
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
   * and current state. The action bodies are unchanged from the native menu. */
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

  /**
   * Add wizard. Asks for the environment FIRST and composes the name as
   * `<env>-<org>`, so the mandatory prefix is structural rather than something
   * you can typo into a permanent refusal.
   */
  async function addFlow(c: CommandCtx, config: Config): Promise<void> {
    const envChoice = await c.ui.select("Add connection — environment?", [
      ENV_DEV,
      ENV_TEST,
      ENV_PROD,
      CANCEL,
    ]);
    if (envChoice === undefined || envChoice === CANCEL) return;
    const env: Env = envChoice === ENV_DEV ? "dev" : envChoice === ENV_TEST ? "test" : "prod";

    const org = await c.ui.input(`Organisation (name becomes "${env}-<org>")`, "cdphp");
    if (org === undefined || org.trim() === "") return c.ui.notify("Cancelled.", "info");
    const name = `${env}-${org.trim()}`;
    if (getConnection(config, name) !== undefined) {
      return c.ui.notify(`'${name}' already exists. Remove it first to re-add.`, "error");
    }

    // SSH tunnel (optional). A blank host means a direct connection. When a host
    // is given, its auth is a key file OR a password; the password goes to the
    // credential store (never to disk), like the MySQL password. db.ts does not
    // tunnel yet, so this is captured for the future tunnelling path.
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
        // Pi's input has no masked mode, so this is typed in the clear.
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

    // Schema is OPTIONAL: blank means no default database — the connection is
    // made schema-less (server-side discovery via op:'schema').
    const schemaRaw = await c.ui.input(`Schema/database for ${name} (blank = none)`, "");
    if (schemaRaw === undefined) return c.ui.notify("Cancelled.", "info");
    const schema = schemaRaw.trim();

    // A dev/test connection pointing at a prod host would be refused at query
    // time; say so now rather than after it is saved.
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

  /**
   * Bulk-import connections from a MySQL Workbench `connections.xml` or pasted
   * JDBC/AWS key-value text. The merge is previewed (pure) so the confirm shows
   * exactly what will be added and skipped; only on confirm is the config
   * written. Passwords found in a JDBC source go straight to the credential
   * store — never to disk — mirroring the add wizard.
   */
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
      // Accept the XML body pasted directly, not only a file path: a Workbench
      // export carries the <?xml declaration or the connection struct marker, so
      // a filesystem path can never be mistaken for one.
      const looksXml =
        body.startsWith("<?xml") || body.includes('struct-name="db.mgmt.Connection"');
      let xml: string;
      if (looksXml) {
        xml = body;
      } else {
        try {
          xml = readFileSync(expandTilde(body), "utf8");
        } catch (error) {
          // A read failure is reported as such — never as "no connections",
          // which means the file was read but held none.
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

    // Preview the merge (pure, no write) so the confirm shows what will happen.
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

  /**
   * Run one runner-backed board action behind a cancel row: a single-row
   * anchored SelectList (Convention A) whose Enter/Esc aborts the in-flight
   * query — the signal destroys the mysql2 connection (and SSH tunnel), so
   * cancel kills the work immediately instead of waiting out a timeout.
   * Headless contexts run the flow directly with no board.
   */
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
    const prepared = await prepare(name);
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
    const prepared = await prepare(name);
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

  /**
   * Prod unlock. The confirm is the second gate: the model cannot answer a UI
   * dialog, and it cannot reach this command at all (handlers run in
   * AgentSession.prompt(), the human-input path).
   */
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
