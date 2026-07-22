/**
 * jardopi-atlassian — Jira + Confluence as ONE `atlassian` tool.
 *
 * The useful slice of the Atlassian MCP server as a direct Pi tool: ops call
 * the hosted MCP server over streamable-http (api.ts) — no MCP
 * subprocess, no SDK, and no classic Cloud REST (the MCP-minted tokens are
 * audience-bound to the MCP resource and 401 against classic REST). Auth is
 * zero-config OAuth 2.1 via that same server (auth.ts): bare
 * `/atlassian` auto-detects — logged out it discovers the auth server,
 * dynamically registers an ephemeral client (RFC 7591 — no manual app
 * registration), and runs the browser PKCE flow; logged in it shows status.
 * Read-only scopes by default; `/atlassian --write` is the step-up re-auth
 * that adds write scopes. The deprecated self-registered 3LO app (classic
 * REST transport) remains behind `"legacy3lo": true` in
 * `~/.pi/agent/jardopi/atlassian/config.json` during rollout. The tool is
 * gated: it registers only when OAuth tokens are present in jardopi state (and
 * the active profile doesn't set `atlassian: false`). Until the preset
 * system lands, that token gate stands in for the work preset. The identity
 * presented to Atlassian is honest — L6 first-party impersonation applies to
 * model providers only.
 */
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayOptions, TUI } from "@earendil-works/pi-tui";
import {
  activeProfile,
  authCodeLogin,
  boardWithSeparator,
  boundTheme,
  card,
  readProfile,
  span,
  type AuthCodeCallbackWaiter,
  type OAuthTokens,
} from "../../core/index.ts";
import {
  ATLASSIAN_AUTH_URL,
  ATLASSIAN_TOKEN_URL,
  AtlassianError,
  AUTH_TIMEOUT_MS,
  boundResult,
  clearAuth,
  confluenceCreatePage,
  confluenceGetPage,
  confluenceSearch,
  confluenceUpdatePage,
  fetchAccessibleSites,
  fetchAccessibleSitesViaMcp,
  fetchWithTimeout,
  jiraComment,
  jiraCreateIssue,
  jiraGetIssue,
  jiraSearch,
  jiraTransition,
  jiraUpdateIssue,
  mcpListTools,
  mergeTokens,
  readAuth,
  renderToolSchemas,
  readConfig,
  tokenAllowsWrite,
  writeAuth,
  type AtlassianConfig,
  type HttpDeps,
} from "./api.ts";
import { mcpLogin } from "./auth.ts";
import { createAtlassianBoard, describeAuthStatus } from "./board.ts";
import {
  describeCall,
  linesComponent,
  opOf,
  renderCallLine,
  renderResultCard,
  resultText,
  type AtlassianCardInput,
  type Fg,
} from "./render.ts";

/** Injectable seams so tests run fully offline (fake fetch + fake browser redirect). */
export interface AtlassianDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  waitForCallback?: AuthCodeCallbackWaiter;
}

/**
 * The render-context fields the card reads (structural — the full
 * ToolRenderContext is not root-exported; mirrors jardopi-tools' RenderCtx).
 */
type RenderCtx = { args: unknown; isError: boolean; isPartial: boolean };

/** Profile-level `atlassian` config, resolved to concrete flags. */
export interface AtlassianMode {
  /** Whether the tool registers at all (interim work-preset gate). */
  enabled: boolean;
  /** When true, only read ops are exposed and write ops are hard-rejected. */
  readOnly: boolean;
}

/**
 * Object form of the profile's `atlassian` extra key. The key also accepts a
 * bare boolean (legacy: any truthy value = enabled, read-write; `false` hides).
 */
const AtlassianProfileConfig = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  readOnly: Type.Optional(Type.Boolean()),
});

/** Narrow an unknown to a plain object (record); undefined for non-objects/arrays. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Resolve the active profile's `atlassian` setting. Back-compat: a bare boolean
 * keeps its old meaning (truthy = enabled, read-write; `false` disables). The
 * object form `{ enabled?, readOnly? }` adds an opt-in read-only mode.
 */
export function resolveAtlassianMode(): AtlassianMode {
  const profile = readProfile(activeProfile());
  // Profile has no index signature; the flag is an extension-owned extra key.
  const flag =
    profile === undefined
      ? undefined
      : (profile as unknown as Record<string, unknown>)["atlassian"];
  if (flag === undefined) return { enabled: true, readOnly: false };
  if (typeof flag === "boolean") return { enabled: flag, readOnly: false };
  if (Check(AtlassianProfileConfig, flag)) {
    return { enabled: flag.enabled ?? true, readOnly: flag.readOnly ?? false };
  }
  const record = asRecord(flag);
  if (record !== undefined) {
    // Object-shaped but malformed (e.g. {"readOnly":"true"} — a quoted boolean).
    // Fail SAFE on the read-only safety toggle: a bad or typo'd readOnly must
    // never silently downgrade to read-write. Honor only an explicit, valid
    // `false`; default every other value (missing/malformed/truthy) to read-only.
    return {
      enabled: record["enabled"] !== false,
      readOnly: record["readOnly"] !== false,
    };
  }
  // Non-object scalar (e.g. a bare string): legacy "any truthy value = enabled".
  return { enabled: true, readOnly: false };
}

/**
 * Work-preset gate (interim): the active profile may set `atlassian: false`
 * (or `{ enabled: false }`) to hide the tool even when authed. When presets
 * land, the work preset flips this flag instead.
 */
export function profileAllows(): boolean {
  return resolveAtlassianMode().enabled;
}

/** Read ops — always exposed. */
export const READ_OPS = ["jira_search", "get_issue", "confluence_search", "get_page"] as const;
/** Write ops — hidden from the schema and rejected by dispatch in read-only mode. */
export const WRITE_OPS = [
  "create_issue",
  "update_issue",
  "transition",
  "comment",
  "create_page",
  "update_page",
] as const;
const WRITE_OP_SET: ReadonlySet<string> = new Set(WRITE_OPS);

function isWriteOp(op: string): boolean {
  return WRITE_OP_SET.has(op);
}

// Op literals are written out (not derived from READ_OPS/WRITE_OPS) so TypeBox
// preserves the string-literal union — the exhaustive dispatch switch depends
// on it. A test asserts the two stay in sync with the exposed schema.
const READ_OP_SCHEMAS = [
  Type.Literal("jira_search"),
  Type.Literal("get_issue"),
  Type.Literal("confluence_search"),
  Type.Literal("get_page"),
] as const;
const WRITE_OP_SCHEMAS = [
  Type.Literal("create_issue"),
  Type.Literal("update_issue"),
  Type.Literal("transition"),
  Type.Literal("comment"),
  Type.Literal("create_page"),
  Type.Literal("update_page"),
] as const;

/** Optional args shared by every op — identical in read-only and read-write schemas. */
const commonProperties = {
  jql: Type.Optional(Type.String({ description: "JQL query (op:jira_search)" })),
  cql: Type.Optional(Type.String({ description: "CQL query (op:confluence_search)" })),
  limit: Type.Optional(Type.Number({ description: "max results (search ops, default 10)" })),
  key: Type.Optional(Type.String({ description: "Jira issue key, e.g. PROJ-123 (issue ops)" })),
  project: Type.Optional(Type.String({ description: "Jira project key (op:create_issue)" })),
  summary: Type.Optional(
    Type.String({ description: "issue summary (op:create_issue|update_issue)" }),
  ),
  description: Type.Optional(
    Type.String({ description: "plain-text issue description (op:create_issue|update_issue)" }),
  ),
  issue_type: Type.Optional(
    Type.String({ description: "issue type name, default Task (op:create_issue)" }),
  ),
  fields: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "raw Jira fields to set (op:update_issue)",
    }),
  ),
  transition: Type.Optional(Type.String({ description: "transition name or id (op:transition)" })),
  body: Type.Optional(
    Type.String({
      description: "comment text (op:comment) or page body in storage format (page ops)",
    }),
  ),
  id: Type.Optional(Type.String({ description: "Confluence page id (page ops)" })),
  space: Type.Optional(Type.String({ description: "Confluence space key (op:create_page)" })),
  title: Type.Optional(Type.String({ description: "page title (op:create_page|update_page)" })),
  parent: Type.Optional(Type.String({ description: "parent page id (op:create_page)" })),
};

/** Full schema: every read + write op is selectable. */
const parameters = Type.Object({
  op: Type.Union([...READ_OP_SCHEMAS, ...WRITE_OP_SCHEMAS], {
    description: "which Jira/Confluence operation to run",
  }),
  ...commonProperties,
});

/** Read-only schema: the model can only see (and thus call) read ops. */
const readOnlyParameters = Type.Object({
  op: Type.Union([...READ_OP_SCHEMAS], {
    description: "which read-only Jira/Confluence operation to run",
  }),
  ...commonProperties,
});

const FULL_DESCRIPTION =
  "Jira + Confluence via Atlassian's hosted MCP server. Jira: op:jira_search (JQL), " +
  "op:get_issue, op:create_issue, op:update_issue, op:transition, op:comment. " +
  "Confluence: op:confluence_search (CQL), op:get_page, op:create_page, " +
  "op:update_page. Returns compact summaries, not raw JSON.";

const READ_ONLY_DESCRIPTION =
  "Jira + Confluence via Atlassian's hosted MCP server — READ-ONLY (no writes). Jira: " +
  "op:jira_search (JQL), op:get_issue. Confluence: op:confluence_search (CQL), " +
  "op:get_page. Returns compact summaries, not raw JSON.";

type Params = Static<typeof parameters>;

function need(value: string | undefined, op: string, name: string): string {
  if (value === undefined || value === "") {
    throw new AtlassianError(`op:${op} requires ${name}`);
  }
  return value;
}

async function dispatch(deps: HttpDeps, params: Params, readOnly: boolean): Promise<string> {
  // Defense in depth: the read-only schema already hides write ops from the
  // model, but reject them here too — the schema is only advisory. (The real
  // boundary is scope-level: a read-only login never mints write scopes.)
  if (readOnly && isWriteOp(params.op)) {
    throw new AtlassianError(
      `op:${params.op} is a write operation, blocked: atlassian is read-only ` +
        "(profile readOnly, or the token was minted without write scopes — " +
        "step up with /atlassian login --write)",
    );
  }
  switch (params.op) {
    case "jira_search":
      return jiraSearch(deps, need(params.jql, params.op, "jql"), params.limit ?? 10);
    case "get_issue":
      return jiraGetIssue(deps, need(params.key, params.op, "key"));
    case "create_issue":
      return jiraCreateIssue(deps, {
        project: need(params.project, params.op, "project"),
        summary: need(params.summary, params.op, "summary"),
        issueType: params.issue_type ?? "Task",
        ...(params.description !== undefined ? { description: params.description } : {}),
      });
    case "update_issue":
      return jiraUpdateIssue(deps, need(params.key, params.op, "key"), {
        ...(params.summary !== undefined ? { summary: params.summary } : {}),
        ...(params.description !== undefined ? { description: params.description } : {}),
        ...(params.fields !== undefined ? { fields: params.fields } : {}),
      });
    case "transition":
      return jiraTransition(
        deps,
        need(params.key, params.op, "key"),
        need(params.transition, params.op, "transition"),
      );
    case "comment":
      return jiraComment(
        deps,
        need(params.key, params.op, "key"),
        need(params.body, params.op, "body"),
      );
    case "confluence_search":
      return confluenceSearch(deps, need(params.cql, params.op, "cql"), params.limit ?? 10);
    case "get_page":
      return confluenceGetPage(deps, need(params.id, params.op, "id"));
    case "create_page":
      return confluenceCreatePage(deps, {
        space: need(params.space, params.op, "space"),
        title: need(params.title, params.op, "title"),
        body: params.body ?? "",
        ...(params.parent !== undefined ? { parent: params.parent } : {}),
      });
    case "update_page":
      return confluenceUpdatePage(deps, need(params.id, params.op, "id"), {
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.body !== undefined ? { body: params.body } : {}),
      });
  }
}

type NotifyUI = Pick<ExtensionUIContext, "notify" | "select">;
/** The command-context slice the fast-path actions need (bare notify + hasUI). */
type NotifyCtx = Pick<ExtensionCommandContext, "ui" | "hasUI">;

/** What a login minted: tokens plus the client identity to persist with them. */
interface MintedLogin {
  tokens: OAuthTokens;
  scopes: string[];
  clientId?: string;
  tokenUrl?: string;
}

/**
 * DEPRECATED: the pre-MCP flow against a self-registered 3LO app from
 * config.json. Kept as a rollout escape hatch behind `"legacy3lo": true`.
 */
async function legacy3loLogin(
  ui: NotifyUI,
  deps: HttpDeps,
  waitForCallback: AuthCodeCallbackWaiter | undefined,
  config: AtlassianConfig,
): Promise<MintedLogin> {
  ui.notify(
    "Atlassian: using the DEPRECATED self-registered 3LO app (legacy3lo in " +
      "config.json) — delete that flag for zero-config login",
    "warning",
  );
  const tokens = await authCodeLogin({
    authUrl: ATLASSIAN_AUTH_URL,
    tokenUrl: ATLASSIAN_TOKEN_URL,
    clientId: config.clientId,
    ...(config.clientSecret !== undefined ? { clientSecret: config.clientSecret } : {}),
    scopes: config.scopes,
    redirectUri: config.redirectUri,
    extraAuthParams: { audience: "api.atlassian.com", prompt: "consent" },
    onAuthUrl: (url) => {
      ui.notify(`Atlassian: open ${url}`, "info");
    },
    // Timeout-bounded so the (deprecated) legacy token exchange can't hang the
    // turn after the browser callback resolves, same as the MCP path.
    fetchImpl: fetchWithTimeout(deps.fetchImpl, AUTH_TIMEOUT_MS),
    now: deps.now,
    ...(waitForCallback !== undefined ? { waitForCallback } : {}),
  });
  return { tokens, scopes: config.scopes };
}

async function login(
  ui: NotifyUI,
  hasUI: boolean,
  deps: HttpDeps,
  waitForCallback: AuthCodeCallbackWaiter | undefined,
  write: boolean,
): Promise<void> {
  // readConfig() only returns a config when a clientId exists, so the legacy
  // flag can never route to a clientId-less flow — it falls back to MCP.
  const config = readConfig();
  const legacyConfig = config !== undefined && config.legacy3lo ? config : undefined;
  const minted: MintedLogin =
    legacyConfig !== undefined
      ? await legacy3loLogin(ui, deps, waitForCallback, legacyConfig)
      : await mcpLogin({
          fetchImpl: deps.fetchImpl,
          now: deps.now,
          write,
          onAuthUrl: (url) => {
            ui.notify(`Atlassian: open ${url}`, "info");
          },
          ...(waitForCallback !== undefined ? { waitForCallback } : {}),
        });
  // Site (cloudId) lookup must match the token's audience: MCP-minted tokens
  // can only reach the MCP server (this is what fixes custom domains — no
  // classic-REST accessible-resources call); legacy 3LO tokens the reverse.
  const sites =
    legacyConfig !== undefined
      ? await fetchAccessibleSites(
          { fetchImpl: fetchWithTimeout(deps.fetchImpl, AUTH_TIMEOUT_MS), now: deps.now },
          minted.tokens.access,
        )
      : await fetchAccessibleSitesViaMcp(deps, minted.tokens.access);
  const first = sites[0];
  if (first === undefined) {
    throw new AtlassianError("no accessible Atlassian sites for this account");
  }
  let site = first;
  if (sites.length > 1 && hasUI) {
    const choice = await ui.select(
      "Atlassian site",
      sites.map((s) => s.name),
    );
    site = sites.find((s) => s.name === choice) ?? first;
  }
  writeAuth(
    mergeTokens(
      {
        cloudId: site.id,
        siteUrl: site.url,
        siteName: site.name,
        scopes: minted.scopes,
        ...(minted.clientId !== undefined ? { clientId: minted.clientId } : {}),
        ...(minted.tokenUrl !== undefined ? { tokenUrl: minted.tokenUrl } : {}),
      },
      minted.tokens,
    ),
  );
  const writable = minted.scopes.some((scope) => scope.startsWith("write:"));
  const modeLabel = writable ? "read-write" : "read-only (/atlassian login --write to step up)";
  ui.notify(`Atlassian: logged in to ${site.name} (${site.url}) — ${modeLabel}`, "info");
}

// Shared by the fast-path `logout` action and the board's `l` key.
function performLogout(ui: NotifyUI): void {
  clearAuth();
  ui.notify("Atlassian: logged out (tokens cleared)", "info");
}

export function setup(pi: ExtensionAPI, deps?: AtlassianDeps): void {
  const http: HttpDeps = {
    fetchImpl: deps?.fetchImpl ?? fetch,
    now: deps?.now ?? Date.now,
  };
  let registered = false;
  // The readOnly flag captured at registration — the mode the tool actually
  // enforces. status reports this so it can never diverge from enforcement even
  // if the active profile changes after the tool has registered.
  let registeredReadOnly = false;

  const registerAtlassianTool = (readOnly: boolean): void => {
    if (registered) return;
    registered = true;
    registeredReadOnly = readOnly;
    pi.registerTool({
      name: "atlassian",
      label: "Atlassian",
      description: readOnly ? READ_ONLY_DESCRIPTION : FULL_DESCRIPTION,
      parameters: readOnly ? readOnlyParameters : parameters,
      // Self-frame the result as a compact card so the (already-bounded) text
      // never lands raw in the chat body for the model to echo.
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
        const input: AtlassianCardInput = {
          op: opOf(context.args),
          text: resultText(result.content),
          isError: context.isError,
          expanded: options.expanded,
        };
        return linesComponent((width) => renderResultCard(input, width, fg));
      },
      async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
        try {
          const text = boundResult(await dispatch(http, params, readOnly));
          return { content: [{ type: "text", text }], details: { op: params.op } };
        } catch (error) {
          const message = boundResult(error instanceof Error ? error.message : String(error));
          return {
            content: [{ type: "text", text: message }],
            details: { op: params.op },
            isError: true,
          };
        }
      },
    });
  };

  // Effective mode = profile readOnly OR the token lacks write scopes. The
  // scope check is the real boundary (a read-only token cannot write even if
  // the schema exposed the ops); hiding the ops just keeps the model honest.
  const effectiveReadOnly = (): boolean =>
    resolveAtlassianMode().readOnly || !tokenAllowsWrite(readAuth());

  const registerIfEnabled = (): void => {
    const mode = resolveAtlassianMode();
    if (mode.enabled) registerAtlassianTool(mode.readOnly || !tokenAllowsWrite(readAuth()));
  };

  // Gate (interim work-preset stand-in): only visible once Atlassian is authed.
  if (readAuth() !== undefined) registerIfEnabled();

  // Shared by the fast-path `login` action and the board's auth/step-up rows,
  // so both paths mint tokens and report the schema-mismatch warning the same
  // way.
  const performLogin = async (write: boolean, ui: NotifyUI, hasUI: boolean): Promise<void> => {
    await login(ui, hasUI, http, deps?.waitForCallback, write);
    registerIfEnabled();
    if (registered && registeredReadOnly !== effectiveReadOnly()) {
      ui.notify(
        "Atlassian: the tool schema was registered in " +
          `${registeredReadOnly ? "read-only" : "read-write"} mode — the new scopes ` +
          "take effect next session",
        "warning",
      );
    }
  };

  // The pre-board text actions (login/logout/status/tools), unchanged in
  // behavior — reachable as fast-path args (`/atlassian login|logout|status|
  // tools`) and, for `login`/`status`-with-no-args, as the fallback in
  // non-interactive contexts where a board can't be mounted.
  const runAction = async (action: string, flags: Set<string>, ctx: NotifyCtx): Promise<void> => {
    try {
      if (action === "login") {
        await performLogin(flags.has("--write"), ctx.ui, ctx.hasUI);
      } else if (action === "logout") {
        performLogout(ctx.ui);
      } else if (action === "status") {
        const auth = readAuth();
        if (auth === undefined) {
          ctx.ui.notify("Atlassian: not logged in — run /atlassian to log in", "info");
        } else {
          // Report the mode the tool actually enforces: the flag captured at
          // registration. Fall back to a live resolve only when the tool never
          // registered (e.g. profile-disabled), where nothing is exposed anyway.
          const readOnly = registered ? registeredReadOnly : effectiveReadOnly();
          ctx.ui.notify(`Atlassian: ${describeAuthStatus(auth, readOnly)}`, "info");
        }
      } else if (action === "tools") {
        // Ground-truth introspection: dump the live server's tool schemas so
        // tool-call arg shapes are fixed from the real `tools/list`, not guessed.
        if (readAuth() === undefined) {
          ctx.ui.notify("Atlassian: not logged in — run /atlassian first", "warning");
        } else {
          ctx.ui.notify(renderToolSchemas(await mcpListTools(http)), "info");
        }
      } else {
        ctx.ui.notify("usage: /atlassian [--write] | logout | status | tools", "warning");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`Atlassian: ${message}`, "error");
    }
  };

  pi.registerCommand("atlassian", {
    description:
      "Atlassian: bare opens a board (auth state, scopes, tools, write step-up); " +
      "/atlassian [--write step-up] | logout | status | tools stay as fast-path args",
    handler: async (args, ctx): Promise<void> => {
      const parts = args
        .trim()
        .split(/\s+/)
        .filter((part) => part !== "");
      const flags = new Set(parts.filter((part) => part.startsWith("--")));
      const words = parts.filter((part) => !part.startsWith("--"));
      const bare = words[0] ?? "";

      if (bare !== "") {
        await runAction(bare, flags, ctx);
        return;
      }

      // `--write` with no word is the pre-board step-up shortcut
      // (`/atlassian --write`, no "login" typed) — keeps working as a direct
      // fast-path, additive to the board's own step-up row.
      if (flags.has("--write")) {
        await runAction("login", flags, ctx);
        return;
      }

      // Non-interactive contexts (no board possible): keep the old
      // auto-detect text behavior — not logged in → log in, else show status.
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        await runAction(readAuth() === undefined ? "login" : "status", flags, ctx);
        return;
      }

      const buildBoard = (tui: TUI, done: (result: undefined) => void): Component =>
        createAtlassianBoard({
          listTheme: getSelectListTheme(),
          readState: () => ({
            auth: readAuth(),
            readOnly: registered ? registeredReadOnly : effectiveReadOnly(),
          }),
          listTools: () => mcpListTools(http),
          login: (write) => performLogin(write, ctx.ui, ctx.hasUI),
          logout: () => {
            performLogout(ctx.ui);
          },
          notify: (message, type) => {
            ctx.ui.notify(message, type);
          },
          requestRender: () => {
            tui.requestRender();
          },
          done,
        });

      // Centered floating card (T-346). On a host too old for overlay support
      // (Pi version drift), the overlay mount rejects — fall back to the anchored
      // in-editor mount so the board still works, never crashing.
      try {
        await ctx.ui.custom<undefined>(
          (tui, theme, _keybindings, done) =>
            boardWithSeparator(
              framedCenter(buildBoard(tui, done), "Atlassian", boundTheme(theme).fg),
              {
                height: "centered",
              },
            ),
          { overlay: true, overlayOptions: atlassianOverlayOptions() },
        );
      } catch {
        ctx.ui.notify("atlassian: centered overlay unsupported — using anchored layout", "warning");
        await ctx.ui.custom<undefined>(
          (tui, _theme, _keybindings, done) => boardWithSeparator(buildBoard(tui, done)),
          { overlay: false },
        );
      }
    },
  });
}

/**
 * Centered-overlay sizing for the `/atlassian` board (T-346): `70%` of the
 * terminal width, capped at 90 so it stays a modal on wide terminals and floored
 * at 40 so it stays usable; `"70%"` when the column count is unknown. Height caps
 * at `80%`. Mirrors `core/tui/board`'s `centeredOverlayOptions` — the board is
 * mounted locally rather than through `mountBoard` because it re-renders in place
 * after async login/logout/tool-fetch and so needs the factory's `tui`
 * (`tui.requestRender`), which `mountBoard`'s `build(done)` callback does not
 * forward.
 */
function atlassianOverlayOptions(): OverlayOptions {
  const cols = process.stdout.columns;
  const width =
    typeof cols === "number" && cols > 0
      ? Math.max(40, Math.min(90, Math.floor(cols * 0.7)))
      : "70%";
  return { anchor: "center", width, maxHeight: "80%" };
}

/**
 * Wrap the board in the same centered frame `core/tui/board` draws: a titled
 * {@link card} with a blank pad row above and below the body and a two-column
 * left inset. The board keeps rendering its own key legend as its last line —
 * that legend changes between the main view and a drill-in, which the frame's
 * static footer could not track — so no legend is passed to the frame here.
 * `handleInput`/`invalidate` forward to the board unchanged.
 */
function framedCenter(inner: Component, title: string, fg: Fg): Component {
  const PAD = 2;
  const wrapper: Component = {
    render: (width: number): string[] => {
      const frameInner = Math.max(1, width - 4);
      const contentWidth = Math.max(1, frameInner - PAD);
      const lead = " ".repeat(PAD);
      const bodyLines = inner.render(contentWidth).map((line) => lead + line);
      return card({ title: span("accent", title), body: ["", ...bodyLines, ""], fg })(width);
    },
    invalidate: (): void => {
      inner.invalidate();
    },
  };
  if (inner.handleInput !== undefined) {
    wrapper.handleInput = (data: string): void => {
      inner.handleInput?.(data);
    };
  }
  return wrapper;
}

export default function (pi: ExtensionAPI): void {
  setup(pi);
}
