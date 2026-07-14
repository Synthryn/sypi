/**
 * jardopi-atlassian — Jira + Confluence as ONE `atlassian` tool (T-053).
 *
 * The useful slice of the Atlassian MCP server as a direct Pi tool: no MCP
 * process, no SDK — plain Atlassian Cloud REST calls (api.ts). Auth is
 * Atlassian OAuth 2.0 (3LO): browser authorization-code + PKCE via core's
 * oauth-code helper — no pasted API keys; only the user-registered app's
 * clientId lives in `~/.pi/agent/jardopi/atlassian/config.json`. The tool is
 * gated: it registers only when OAuth tokens are present in jardopi state (and
 * the active profile doesn't set `atlassian: false`). Until T-038's preset
 * system lands, that token gate stands in for the work preset. The identity
 * presented to Atlassian is the user's own OAuth app — honest, never
 * impersonated (L6 first-party impersonation applies to model providers only).
 */
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  authCodeLogin,
  readProfile,
  type AuthCodeCallbackWaiter,
} from "../../core/index.ts";
import {
  ATLASSIAN_AUTH_URL,
  ATLASSIAN_TOKEN_URL,
  AtlassianError,
  clearAuth,
  configPath,
  confluenceCreatePage,
  confluenceGetPage,
  confluenceSearch,
  confluenceUpdatePage,
  DEFAULT_REDIRECT_URI,
  fetchAccessibleSites,
  jiraComment,
  jiraCreateIssue,
  jiraGetIssue,
  jiraSearch,
  jiraTransition,
  jiraUpdateIssue,
  mergeTokens,
  readAuth,
  readConfig,
  writeAuth,
  type HttpDeps,
} from "./api.ts";

/** Injectable seams so tests run fully offline (fake fetch + fake browser redirect). */
export interface AtlassianDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  waitForCallback?: AuthCodeCallbackWaiter;
}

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
 * (or `{ enabled: false }`) to hide the tool even when authed. When T-038
 * presets land, the work preset flips this flag instead.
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
  "Jira + Confluence over Atlassian Cloud REST. Jira: op:jira_search (JQL), " +
  "op:get_issue, op:create_issue, op:update_issue, op:transition, op:comment. " +
  "Confluence: op:confluence_search (CQL), op:get_page, op:create_page, " +
  "op:update_page. Returns compact summaries, not raw JSON.";

const READ_ONLY_DESCRIPTION =
  "Jira + Confluence over Atlassian Cloud REST — READ-ONLY (no writes). Jira: " +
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
  // model, but reject them here too — the schema is only advisory.
  if (readOnly && isWriteOp(params.op)) {
    throw new AtlassianError(
      `op:${params.op} is a write operation, blocked by the active profile's atlassian read-only mode`,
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

async function login(
  ui: NotifyUI,
  hasUI: boolean,
  deps: HttpDeps,
  waitForCallback: AuthCodeCallbackWaiter | undefined,
): Promise<boolean> {
  const config = readConfig();
  if (config === undefined) {
    ui.notify(
      "Atlassian: no OAuth app configured. Create an OAuth 2.0 (3LO) app at " +
        `developer.atlassian.com/console, add callback URL ${DEFAULT_REDIRECT_URI}, ` +
        `grant the Jira/Confluence scopes, then write {"clientId":"<your app's client id>"} ` +
        `to ${configPath()} and rerun /atlassian login.`,
      "error",
    );
    return false;
  }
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
    fetchImpl: deps.fetchImpl,
    now: deps.now,
    ...(waitForCallback !== undefined ? { waitForCallback } : {}),
  });
  const sites = await fetchAccessibleSites(deps, tokens.access);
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
  writeAuth(mergeTokens({ cloudId: site.id, siteUrl: site.url, siteName: site.name }, tokens));
  ui.notify(`Atlassian: logged in to ${site.name} (${site.url})`, "info");
  return true;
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
      async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
        try {
          const text = await dispatch(http, params, readOnly);
          return { content: [{ type: "text", text }], details: { op: params.op } };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: "text", text: message }],
            details: { op: params.op },
            isError: true,
          };
        }
      },
    });
  };

  const registerIfEnabled = (): void => {
    const mode = resolveAtlassianMode();
    if (mode.enabled) registerAtlassianTool(mode.readOnly);
  };

  // Gate (interim work-preset stand-in): only visible once Atlassian is authed.
  if (readAuth() !== undefined) registerIfEnabled();

  pi.registerCommand("atlassian", {
    description: "Atlassian OAuth: /atlassian login | logout | status",
    handler: async (args, ctx): Promise<void> => {
      const action = args.trim() === "" ? "status" : args.trim();
      try {
        if (action === "login") {
          const ok = await login(ctx.ui, ctx.hasUI, http, deps?.waitForCallback);
          if (ok) registerIfEnabled();
        } else if (action === "logout") {
          clearAuth();
          ctx.ui.notify("Atlassian: logged out (tokens cleared)", "info");
        } else if (action === "status") {
          const auth = readAuth();
          if (auth === undefined) {
            ctx.ui.notify("Atlassian: not logged in — run /atlassian login", "info");
          } else {
            const expiry =
              auth.expires !== undefined
                ? `, token expires ${new Date(auth.expires).toISOString()}`
                : "";
            // Report the mode the tool actually enforces: the flag captured at
            // registration. Fall back to a live resolve only when the tool never
            // registered (e.g. profile-disabled), where nothing is exposed anyway.
            const effectiveReadOnly = registered
              ? registeredReadOnly
              : resolveAtlassianMode().readOnly;
            const modeLabel = effectiveReadOnly ? "read-only" : "read-write";
            ctx.ui.notify(
              `Atlassian: ${auth.siteName} (${auth.siteUrl}) — ${modeLabel}${expiry}`,
              "info",
            );
          }
        } else {
          ctx.ui.notify("usage: /atlassian login | logout | status", "warning");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Atlassian: ${message}`, "error");
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  setup(pi);
}
