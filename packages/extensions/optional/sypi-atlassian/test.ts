import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type {
  ExtensionContext,
  ExtensionOAuthHost,
} from "@synthryn/sypi-coding-agent/extension-api";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import {
  renderToolCallLine as renderCallLine,
  renderToolCard,
  type ToolCardInput as CardInput,
} from "../../../coding-agent/src/core/tui/tool-card.ts";
import type { BoundTheme } from "../../../coding-agent/src/core/tui/span.ts";
import type { AuthCodeCallbackWaiter } from "../../../coding-agent/src/core/oauth-code.ts";
import { createExtensionOAuthHost } from "../../../coding-agent/src/core/extension-oauth-host.ts";
import {
  CredentialStoreUnavailableError,
  type CredentialStore,
} from "../../../coding-agent/src/core/credentials.ts";
import extension, {
  READ_OPS,
  resolveAtlassianMode,
  setup,
  WRITE_OPS,
  type AtlassianDeps,
} from "./src/index.ts";
import {
  AUTH_TIMEOUT_MS,
  boundResult,
  configPath,
  DEFAULT_REDIRECT_URI,
  MAX_RESULT_CHARS,
  MCP_ENDPOINT,
  MCP_TIMEOUT_MS,
  authStorePath,
  purgeSelfRegisteredCredentials,
  readAuth,
  storageToText,
  storedAuthKind,
  textToAdf,
  tokenAllowsWrite,
  truncate,
  writeAuth,
  type McpToolSchema,
  type StoredAuth,
} from "./src/api.ts";
import { MCP_METADATA_URL, READ_SCOPES, WRITE_SCOPES } from "./src/auth.ts";
import { atlassianSpec, describeCall, opOf, resultText } from "./src/render.ts";
import {
  buildMainRows,
  buildScopeRows,
  buildToolRows,
  createAtlassianBoard,
  describeAuthStatus,
  type AtlassianBoardDeps,
} from "./src/board.ts";

/** Identity colouring: strip theme escapes so assertions see plain text. */
const cardTheme: BoundTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

const SITE = "https://acme.atlassian.net";

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

interface Scripted {
  status: number;
  body?: unknown;
  /** Raw SSE body, served with Content-Type: text/event-stream. */
  sse?: string;
  /** Extra response headers (e.g. mcp-session-id). */
  resHeaders?: Record<string, string>;
}

function scriptedFetch(script: Scripted[], seen: Recorded[]): typeof fetch {
  return async (input, init) => {
    const next = script.shift();
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    if (next === undefined) throw new Error(`scripted fetch exhausted for ${String(input)}`);
    seen.push({
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers as Record<string, string> | undefined) ?? {},
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (next.status === 204) return new Response(null, { status: 204 });
    const headers = next.resHeaders ?? {};
    if (next.sse !== undefined) {
      return new Response(next.sse, {
        status: next.status,
        headers: { "Content-Type": "text/event-stream", ...headers },
      });
    }
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status, headers });
  };
}

/** A transport that never resolves AND ignores the abort signal, proving the timeout race breaks the hang. */
const neverFetch: typeof fetch = () => new Promise<Response>(() => undefined);

/**
 * Serves `responses` for the first N calls, then hangs forever, modeling a
 * token endpoint that stops responding AFTER the browser callback resolved.
 */
function hangAfter(responses: Scripted[], seen: Recorded[]): typeof fetch {
  const script = [...responses];
  const base = scriptedFetch(script, seen);
  return (input, init) => {
    if (script.length > 0) return base(input, init);
    seen.push({
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      url: String(input),
      method: init?.method ?? "GET",
      headers: {},
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Promise<Response>(() => undefined);
  };
}

function jsonBody(record: Recorded | undefined): unknown {
  return JSON.parse(record?.body ?? "{}") as unknown;
}

function dig(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Write the config file the withdrawn client-id path used to read. */
function seedWithdrawnConfig(extra?: Record<string, unknown>): void {
  writeFileSync(configPath(), JSON.stringify({ clientId: "test-client", ...extra }));
}

/** In-memory CredentialStore double; `unavailable` makes every call reject like a headless keychain. */
function fakeCredentialStore(opts?: { unavailable?: boolean }): CredentialStore & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>();
  const unavailable = opts?.unavailable ?? false;
  return {
    data,
    get: (_s, a) => {
      if (unavailable) return Promise.reject(new CredentialStoreUnavailableError("test"));
      return Promise.resolve(data.get(a));
    },
    set: (_s, a, v) => {
      if (unavailable) return Promise.reject(new CredentialStoreUnavailableError("test"));
      data.set(a, v);
      return Promise.resolve();
    },
    delete: (_s, a) => Promise.resolve(data.delete(a)),
  };
}

/**
 * `setup` with a fake credential store unless the test supplies one, so no
 * test ever reaches the real OS keyring.
 */
type TestDeps = AtlassianDeps & {
  readonly waitForCallback?: AuthCodeCallbackWaiter;
  readonly store?: CredentialStore;
};

function fakeOAuthHost(deps: TestDeps, store: CredentialStore): ExtensionOAuthHost {
  return createExtensionOAuthHost({
    credentials: store,
    fetch: deps.fetchImpl ?? fetch,
    now: deps.now ?? Date.now,
    ...(deps.waitForCallback === undefined ? {} : { waitForCallback: deps.waitForCallback }),
  });
}

function setupExt(api: Parameters<typeof setup>[0], deps: TestDeps): void {
  const store = deps.store ?? fakeCredentialStore();
  setup(api, {
    fetchImpl: deps.fetchImpl,
    now: deps.now,
    oauth: deps.oauth ?? fakeOAuthHost(deps, store),
  });
}

function baseAuth(): StoredAuth {
  return {
    access: "acc-1",
    refresh: "ref-1",
    cloudId: "cloud-1",
    siteUrl: SITE,
    siteName: "Acme",
    clientId: "dcr-client-1",
    tokenUrl: TOKEN_ENDPOINT,
    scopes: [...READ_SCOPES, ...WRITE_SCOPES],
  };
}

const okWaiter: AuthCodeCallbackWaiter = (_uri, state) =>
  Promise.resolve({ code: "auth-1", state });

const badWaiter: AuthCodeCallbackWaiter = () => Promise.resolve({ code: "auth-1", state: "WRONG" });

// --- zero-config MCP OAuth fixtures (discovery → DCR → token) ---------------

const AUTH_ENDPOINT = "https://auth.example.com/authorize";
const TOKEN_ENDPOINT = "https://auth.example.com/token";
const REGISTER_ENDPOINT = "https://auth.example.com/register";

function mcpDiscovery(): Scripted {
  return {
    status: 200,
    body: {
      // issuer intentionally mismatched: the flow must not validate it
      // (Atlassian's live metadata has a known issuer-mismatch bug).
      issuer: "https://mismatch.example.com",
      authorization_endpoint: AUTH_ENDPOINT,
      token_endpoint: TOKEN_ENDPOINT,
      registration_endpoint: REGISTER_ENDPOINT,
    },
  };
}

function mcpRegistration(): Scripted {
  return { status: 201, body: { client_id: "dcr-client-1" } };
}

function mcpToken(): Scripted {
  return { status: 200, body: { access_token: "acc-1", refresh_token: "ref-1", expires_in: 3600 } };
}

// --- MCP streamable-http fixtures (initialize → tools/call) -----------------

function rpcResult(id: number, result: unknown, resHeaders?: Record<string, string>): Scripted {
  return {
    status: 200,
    body: { jsonrpc: "2.0", id, result },
    ...(resHeaders !== undefined ? { resHeaders } : {}),
  };
}

function mcpInit(resHeaders?: Record<string, string>): Scripted {
  return rpcResult(
    1,
    {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "atlassian", version: "1.0" },
    },
    resHeaders,
  );
}

/** 202-accepted `notifications/initialized` (no body). */
function mcpAck(): Scripted {
  return { status: 202, body: {} };
}

/** A tools/call result whose content is one text block. */
function mcpToolText(id: number, text: string): Scripted {
  return rpcResult(id, { content: [{ type: "text", text }], isError: false });
}

/** getAccessibleAtlassianResources reply (login-time site listing over MCP). */
function mcpSites(sites: unknown[]): Scripted {
  return mcpToolText(2, JSON.stringify(sites));
}

function mcpLoginScript(): Scripted[] {
  return [
    mcpDiscovery(),
    mcpRegistration(),
    mcpToken(),
    mcpInit(),
    mcpAck(),
    mcpSites([{ id: "cloud-1", url: SITE, name: "Acme" }]),
  ];
}

/** Parse the authorize URL out of the "Atlassian: open <url>" notification. */
function authorizeUrl(h: Harness): URL {
  const note = h.notifications.findLast((n) => n.message.startsWith("Atlassian: open "));
  if (note === undefined) throw new Error("no authorize-URL notification recorded");
  return new URL(note.message.slice("Atlassian: open ".length));
}

/** The `op` literal values a registered tool's schema exposes to the model. */
function opUnion(params: unknown): string[] {
  const anyOf = dig(params, "properties", "op", "anyOf");
  if (!Array.isArray(anyOf)) return [];
  return anyOf.map((s) => dig(s, "const")).filter((c): c is string => typeof c === "string");
}

/** Harness + seeded auth + scripted fetch, tool registered via the token gate. */
function authedSetup(
  script: Scripted[],
  options?: { auth?: StoredAuth; deps?: Partial<TestDeps>; profileAtlassian?: unknown },
): { h: Harness; seen: Recorded[] } {
  const h = createHarness();
  writeAuth(options?.auth ?? baseAuth());
  if (typeof options?.profileAtlassian === "object" && options.profileAtlassian !== null) {
    h.scopedSettings.set(
      "atlassian",
      options.profileAtlassian as Readonly<Record<string, unknown>>,
    );
  }
  const seen: Recorded[] = [];
  setupExt(h.pi, { fetchImpl: scriptedFetch(script, seen), now: () => 0, ...options?.deps });
  return { h, seen };
}

/**
 * A ctx whose `ui.custom` records each call (factory + options) and resolves
 * `undefined`, enough to assert the board mount shape without exercising
 * the factory (the board's own logic is tested directly below).
 */
function customCaptureCtx(h: Harness): {
  ctx: ExtensionContext;
  calls: Array<{ options: unknown }>;
} {
  const calls: Array<{ options: unknown }> = [];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  const ctx = {
    ...base,
    ui: {
      ...ui,
      custom: (_factory: unknown, options?: unknown): Promise<undefined> => {
        calls.push({ options });
        return Promise.resolve(undefined);
      },
    },
  } as unknown as ExtensionContext;
  return { ctx, calls };
}

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

function fakeToolSchema(name: string): McpToolSchema {
  return { name, description: `${name} description`, required: [], properties: [] };
}

describe("sypi-atlassian token storage", () => {
  it("round-trips tokens through the 0600 store", () => {
    createHarness();
    const auth = baseAuth();
    writeAuth(auth);
    expect(readAuth()).toEqual(auth);
  });

  it("writes the token file 0600 and re-asserts 0600 on overwrite", () => {
    createHarness();
    writeAuth(baseAuth());
    const modeAfterCreate = statSync(authStorePath()).mode & 0o777;
    expect(modeAfterCreate).toBe(0o600);
    // A second write over the existing file must keep perms locked to 0600
    // (the naive writeFileSync(mode) path would silently leave them as-is).
    writeAuth({ ...baseAuth(), access: "acc-2" });
    expect(statSync(authStorePath()).mode & 0o777).toBe(0o600);
    expect(readAuth()?.access).toBe("acc-2");
  });

  it("leaves no temp file behind after an atomic write", () => {
    createHarness();
    writeAuth(baseAuth());
    const dir = dirname(authStorePath());
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("sypi-atlassian", () => {
  it("pins endpoints to Atlassian hosts and asks for offline_access", () => {
    expect(MCP_METADATA_URL.startsWith("https://mcp.atlassian.com/")).toBe(true);
    expect(MCP_ENDPOINT).toBe("https://mcp.atlassian.com/v1/mcp");
    expect(READ_SCOPES).toContain("offline_access");
  });

  it("keeps the scope sets least-privilege: reads never write, writes only write", () => {
    expect(READ_SCOPES).toContain("offline_access");
    expect(READ_SCOPES).toContain("read:jira-work");
    expect(READ_SCOPES).toContain("read:confluence-content.all");
    for (const scope of READ_SCOPES) expect(scope.startsWith("write:")).toBe(false);
    expect([...WRITE_SCOPES]).toEqual([
      "write:jira-work",
      "write:confluence-content",
      "write:confluence-space",
    ]);
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });

  describe("gating", () => {
    it("hides the tool when no tokens are stored, but registers the command", () => {
      const h = createHarness();
      setupExt(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      expect(h.tools.has("atlassian")).toBe(false);
      expect(h.commands.has("atlassian")).toBe(true);
    });

    it("registers the tool when tokens are present in sypi state", () => {
      const h = createHarness();
      writeAuth(baseAuth());
      setupExt(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      expect(h.tools.has("atlassian")).toBe(true);
    });

    it("stays hidden when registration-scoped settings disable Atlassian", () => {
      const h = createHarness();
      writeAuth(baseAuth());
      h.scopedSettings.set("atlassian", { enabled: false });
      setupExt(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      expect(h.tools.has("atlassian")).toBe(false);
    });

    it("stays hidden when the profile object sets { enabled: false }", () => {
      const { h } = authedSetup([], { profileAtlassian: { enabled: false } });
      expect(h.tools.has("atlassian")).toBe(false);
    });
  });

  describe("profile config (resolveAtlassianMode)", () => {
    it("defaults to enabled read-write with no profile", () => {
      createHarness();
      expect(resolveAtlassianMode()).toEqual({ enabled: true, readOnly: false });
    });

    it("keeps the legacy boolean meaning (true = enabled read-write)", () => {
      createHarness();
      expect(resolveAtlassianMode(true)).toEqual({ enabled: true, readOnly: false });
    });

    it("treats boolean false as disabled", () => {
      createHarness();
      expect(resolveAtlassianMode(false)).toEqual({ enabled: false, readOnly: false });
    });

    it("reads read-only mode from the object form", () => {
      createHarness();
      expect(resolveAtlassianMode({ readOnly: true })).toEqual({ enabled: true, readOnly: true });
    });

    it("accepts the trusted effective block projected by the host", () => {
      expect(resolveAtlassianMode({ enabled: false, readOnly: true })).toEqual({
        enabled: false,
        readOnly: true,
      });
    });

    it("enforces a trusted project disable at tool execution", async () => {
      const h = createHarness();
      writeAuth(baseAuth());
      setupExt(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      h.scopedSettings.set("atlassian", { enabled: false });

      const result = await h.callTool("atlassian", {
        op: "create_issue",
        project: "PROJ",
        summary: "blocked",
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe("atlassian is disabled by this profile");
    });

    it("honors an explicit enabled + readOnly object", () => {
      createHarness();
      expect(resolveAtlassianMode({ enabled: true, readOnly: false })).toEqual({
        enabled: true,
        readOnly: false,
      });
    });

    it("falls back to enabled read-write on an unrecognized scalar shape", () => {
      createHarness();
      expect(resolveAtlassianMode("weird")).toEqual({ enabled: true, readOnly: false });
    });

    it("fails safe to read-only on a malformed object (quoted-boolean readOnly)", () => {
      createHarness();
      expect(resolveAtlassianMode({ readOnly: "true" })).toEqual({ enabled: true, readOnly: true });
    });

    it("still honors a valid enabled:false when another field is malformed", () => {
      createHarness();
      expect(resolveAtlassianMode({ enabled: false, readOnly: 1 })).toEqual({
        enabled: false,
        readOnly: true,
      });
    });
  });

  describe("read-only mode", () => {
    it("full schema exposes every read and write op (kept in sync with the tuples)", () => {
      const { h } = authedSetup([]);
      const exposed = opUnion(h.tools.get("atlassian")?.parameters);
      expect(exposed).toEqual([...READ_OPS, ...WRITE_OPS]);
    });

    it("read-only schema hides write ops from the model", () => {
      const { h } = authedSetup([], { profileAtlassian: { readOnly: true } });
      expect(h.tools.has("atlassian")).toBe(true);
      const exposed = opUnion(h.tools.get("atlassian")?.parameters);
      expect(exposed).toEqual([...READ_OPS]);
      for (const write of WRITE_OPS) expect(exposed).not.toContain(write);
    });

    it("dispatch hard-rejects every write op in read-only mode without hitting the network", async () => {
      for (const op of WRITE_OPS) {
        const { h, seen } = authedSetup([], { profileAtlassian: { readOnly: true } });
        const result = await h.callTool("atlassian", {
          op,
          key: "X-1",
          project: "X",
          summary: "s",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain("read-only");
        expect(seen.length).toBe(0);
      }
    });

    it("still runs read ops in read-only mode", async () => {
      const { h, seen } = authedSetup(
        [mcpInit(), mcpAck(), mcpToolText(2, JSON.stringify({ issues: [] }))],
        { profileAtlassian: { readOnly: true } },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("no issues match");
      expect(dig(jsonBody(seen[2]), "params", "name")).toBe("searchJiraIssuesUsingJql");
    });

    it("read-write mode dispatches write ops normally", async () => {
      const { h } = authedSetup(
        [mcpInit(), mcpAck(), mcpToolText(2, JSON.stringify({ key: "X-9" }))],
        { profileAtlassian: { enabled: true } },
      );
      const result = await h.callTool("atlassian", {
        op: "create_issue",
        project: "X",
        summary: "New thing",
      });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe(`created X-9  ${SITE}/browse/X-9`);
    });

    it("a token minted without write scopes forces read-only even in a read-write profile", async () => {
      const { h, seen } = authedSetup([], {
        auth: { ...baseAuth(), scopes: [...READ_SCOPES] },
        profileAtlassian: { enabled: true, readOnly: false },
      });
      expect(opUnion(h.tools.get("atlassian")?.parameters)).toEqual([...READ_OPS]);
      const result = await h.callTool("atlassian", {
        op: "create_issue",
        project: "X",
        summary: "s",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("--write");
      expect(seen.length).toBe(0);
    });

    it("tokens with no recorded scopes are treated as read-only", () => {
      const { scopes: _drop, ...noScopes } = baseAuth();
      expect(tokenAllowsWrite(noScopes)).toBe(false);
      expect(tokenAllowsWrite(undefined)).toBe(false);
      expect(tokenAllowsWrite(baseAuth())).toBe(true);
      expect(tokenAllowsWrite({ ...baseAuth(), scopes: ["read:jira-work"] })).toBe(false);
      expect(tokenAllowsWrite({ ...baseAuth(), scopes: ["write:jira-work"] })).toBe(true);
    });

    it("status reports read-only mode", async () => {
      const { h } = authedSetup([], { profileAtlassian: { readOnly: true } });
      await h.runCommand("atlassian", "status");
      expect(h.notifications.at(-1)?.message).toContain("read-only");
    });

    it("status reports read-write mode by default", async () => {
      const { h } = authedSetup([]);
      await h.runCommand("atlassian", "status");
      expect(h.notifications.at(-1)?.message).toContain("read-write");
    });

    it("status reports the enforced mode, not a profile edited after registration", async () => {
      // Tool registers read-write; a later switch to a read-only profile must not
      // make status claim "read-only" while the registered tool still writes.
      const { h } = authedSetup([]);
      h.scopedSettings.set("atlassian", { readOnly: true });
      await h.runCommand("atlassian", "status");
      expect(h.notifications.at(-1)?.message).toContain("read-write");
    });
  });

  describe("/atlassian login (zero-config MCP OAuth 2.1, offline)", () => {
    it("discovers, registers a DCR client, runs PKCE, and stores tokens + site — no config.json", async () => {
      const h = createHarness();
      const seen: Recorded[] = [];
      const fetchImpl = scriptedFetch(mcpLoginScript(), seen);
      setupExt(h.pi, { fetchImpl, now: () => 0, waitForCallback: okWaiter });
      expect(h.tools.has("atlassian")).toBe(false);
      await h.runCommand("atlassian", "login");

      // 1. discovery
      expect(seen[0]?.url).toBe(MCP_METADATA_URL);
      expect(seen[0]?.method).toBe("GET");

      // 2. dynamic client registration (public client, localhost callback)
      expect(seen[1]?.url).toBe(REGISTER_ENDPOINT);
      expect(seen[1]?.method).toBe("POST");
      const registration = jsonBody(seen[1]);
      expect(dig(registration, "redirect_uris")).toEqual([DEFAULT_REDIRECT_URI]);
      expect(dig(registration, "token_endpoint_auth_method")).toBe("none");
      expect(dig(registration, "grant_types")).toEqual(["authorization_code", "refresh_token"]);

      // 3-4. authorize URL uses the DCR-minted client + PKCE
      const authorize = authorizeUrl(h);
      expect(authorize.toString().startsWith(AUTH_ENDPOINT)).toBe(true);
      expect(authorize.searchParams.get("client_id")).toBe("dcr-client-1");
      expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authorize.searchParams.get("code_challenge")).not.toBeNull();
      // RFC 8707: the token is minted FOR the MCP resource; the classic-REST
      // audience (api.atlassian.com) is gone, it was the post-login-401 bug.
      expect(authorize.searchParams.get("resource")).toBe(MCP_ENDPOINT);
      expect(authorize.searchParams.get("audience")).toBeNull();
      expect(authorize.toString()).not.toContain("sypi");

      // 5-6. token exchange against the DISCOVERED endpoint, no client_secret
      expect(seen[2]?.url).toBe(TOKEN_ENDPOINT);
      expect(seen[2]?.body).toContain("grant_type=authorization_code");
      expect(seen[2]?.body).toContain("client_id=dcr-client-1");
      expect(seen[2]?.body).toContain("code=auth-1");
      expect(seen[2]?.body).not.toContain("client_secret");
      // RFC 8707: the resource is re-stated on the token request; the token
      // endpoint is where the audience is actually minted.
      expect(new URLSearchParams(seen[2]?.body ?? "").get("resource")).toBe(MCP_ENDPOINT);

      // 7. cloudId via the MCP server itself, NEVER classic accessible-resources
      expect(seen[3]?.url).toBe(MCP_ENDPOINT);
      expect(seen[3]?.method).toBe("POST");
      expect(seen[3]?.headers["Authorization"]).toBe("Bearer acc-1");
      expect(dig(jsonBody(seen[3]), "method")).toBe("initialize");
      expect(dig(jsonBody(seen[4]), "method")).toBe("notifications/initialized");
      expect(dig(jsonBody(seen[5]), "method")).toBe("tools/call");
      expect(dig(jsonBody(seen[5]), "params", "name")).toBe("getAccessibleAtlassianResources");
      for (const record of seen) {
        expect(record.url).not.toContain("/oauth/token/accessible-resources");
      }

      // 8. persisted tokens carry the client identity for rotation-safe refresh
      const auth = readAuth();
      expect(auth?.access).toBe("acc-1");
      expect(auth?.refresh).toBe("ref-1");
      expect(auth?.cloudId).toBe("cloud-1");
      expect(auth?.siteUrl).toBe(SITE);
      expect(auth?.clientId).toBe("dcr-client-1");
      expect(auth?.tokenUrl).toBe(TOKEN_ENDPOINT);
      expect(auth?.scopes).toEqual([...READ_SCOPES]);
      expect(h.tools.has("atlassian")).toBe(true);
    });

    it("derives the PKCE challenge as S256(code_verifier)", async () => {
      const h = createHarness();
      const seen: Recorded[] = [];
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(mcpLoginScript(), seen),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      const challenge = authorizeUrl(h).searchParams.get("code_challenge");
      const verifier = new URLSearchParams(seen[2]?.body ?? "").get("code_verifier");
      expect(verifier).not.toBeNull();
      expect(
        createHash("sha256")
          .update(verifier ?? "")
          .digest("base64url"),
      ).toBe(challenge);
    });

    it("requests ONLY read scopes by default, so the tool registers read-only", async () => {
      const h = createHarness();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(mcpLoginScript(), []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      const scope = authorizeUrl(h).searchParams.get("scope") ?? "";
      const requested = scope.split(" ");
      expect(requested).toEqual([...READ_SCOPES]);
      expect(requested.some((s) => s.startsWith("write:"))).toBe(false);
      expect(tokenAllowsWrite(readAuth())).toBe(false);
      expect(opUnion(h.tools.get("atlassian")?.parameters)).toEqual([...READ_OPS]);
      expect(h.notifications.at(-1)?.message).toContain("read-only");
    });

    it("login --write steps up: read + write scopes, tool registers read-write", async () => {
      const h = createHarness();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(mcpLoginScript(), []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login --write");
      const scope = authorizeUrl(h).searchParams.get("scope") ?? "";
      expect(scope.split(" ")).toEqual([...READ_SCOPES, ...WRITE_SCOPES]);
      expect(readAuth()?.scopes).toEqual([...READ_SCOPES, ...WRITE_SCOPES]);
      expect(tokenAllowsWrite(readAuth())).toBe(true);
      expect(opUnion(h.tools.get("atlassian")?.parameters)).toEqual([...READ_OPS, ...WRITE_OPS]);
      expect(h.notifications.at(-1)?.message).toContain("read-write");
    });

    it("step-up after a read-only registration warns that the schema updates next session", async () => {
      const h = createHarness();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch([...mcpLoginScript(), ...mcpLoginScript()], []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      expect(opUnion(h.tools.get("atlassian")?.parameters)).toEqual([...READ_OPS]);
      await h.runCommand("atlassian", "login --write");
      // tokens ARE stepped up immediately; only the already-registered schema lags
      expect(tokenAllowsWrite(readAuth())).toBe(true);
      expect(opUnion(h.tools.get("atlassian")?.parameters)).toEqual([...READ_OPS]);
      expect(h.notifications.at(-1)?.message).toContain("next session");
    });

    it("lets the user pick a site when the account has several", async () => {
      const h = createHarness();
      const seen: Recorded[] = [];
      const fetchImpl = scriptedFetch(
        [
          mcpDiscovery(),
          mcpRegistration(),
          mcpToken(),
          mcpInit(),
          mcpAck(),
          mcpSites([
            { id: "cloud-a", url: "https://a.atlassian.net", name: "Alpha" },
            { id: "cloud-b", url: "https://b.atlassian.net", name: "Beta" },
          ]),
        ],
        seen,
      );
      setupExt(h.pi, { fetchImpl, now: () => 0, waitForCallback: okWaiter });
      h.queueSelect("Beta");
      await h.runCommand("atlassian", "login");
      expect(readAuth()?.cloudId).toBe("cloud-b");
    });

    it("resolves the cloudId of a custom-domain site (/atlassian login)", async () => {
      const h = createHarness();
      const seen: Recorded[] = [];
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(
          [
            mcpDiscovery(),
            mcpRegistration(),
            mcpToken(),
            mcpInit(),
            mcpAck(),
            // A custom domain breaks the old REST cloudId lookup; over MCP the
            // server hands back the cloudId directly, whatever the URL is.
            mcpSites([{ id: "cloud-custom", url: "https://wiki.example.com", name: "Acme" }]),
          ],
          seen,
        ),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      expect(readAuth()?.cloudId).toBe("cloud-custom");
      expect(readAuth()?.siteUrl).toBe("https://wiki.example.com");
      expect(seen[0]?.url).toBe(MCP_METADATA_URL);
    });

    it("bare /atlassian in a non-interactive context falls back to auto-detect status text", async () => {
      // No board is possible without a TUI; the pre-board auto-detect text
      // behavior is the fallback.
      const { h, seen } = authedSetup([]);
      h.mode = "print";
      h.hasUI = false;
      await h.runCommand("atlassian");
      expect(h.notifications.at(-1)?.message).toContain("Acme");
      expect(seen.length).toBe(0); // no OAuth flow started
    });

    it("bare /atlassian in an interactive TUI mounts the centered Convention-A board", async () => {
      const { h } = authedSetup([]);
      const { ctx, calls } = customCaptureCtx(h);
      await h.commands.get("atlassian")?.handler("", ctx);
      expect(calls).toHaveLength(1);
      const options = calls[0]?.options as {
        overlay?: boolean;
        overlayOptions?: () => { anchor?: string };
      };
      expect(options.overlay).toBe(true);
      expect(options.overlayOptions?.().anchor).toBe("center");
    });

    it("/atlassian --write steps up without typing 'login'", async () => {
      const h = createHarness();
      writeAuth({ ...baseAuth(), scopes: [...READ_SCOPES] });
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(mcpLoginScript(), []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "--write");
      const scope = authorizeUrl(h).searchParams.get("scope") ?? "";
      expect(scope.split(" ")).toEqual([...READ_SCOPES, ...WRITE_SCOPES]);
      expect(readAuth()?.scopes).toEqual([...READ_SCOPES, ...WRITE_SCOPES]);
    });

    it("aborts on OAuth state mismatch without exchanging the code", async () => {
      const h = createHarness();
      const seen: Recorded[] = [];
      setupExt(h.pi, {
        fetchImpl: scriptedFetch([mcpDiscovery(), mcpRegistration()], seen),
        now: () => 0,
        waitForCallback: badWaiter,
      });
      await h.runCommand("atlassian", "login");
      expect(seen.length).toBe(2); // discovery + registration only, no token call
      const errorNote = h.notifications.find((n) => n.level === "error");
      expect(errorNote?.message).toContain("state mismatch");
      expect(readAuth()).toBeUndefined();
    });

    it("fails clearly when discovery metadata is malformed", async () => {
      const h = createHarness();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch([{ status: 200, body: { issuer: "x" } }], []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      const note = h.notifications.find((n) => n.level === "error");
      expect(note?.message).toContain("malformed");
      expect(readAuth()).toBeUndefined();
    });

    it("fails clearly when dynamic client registration is rejected", async () => {
      const h = createHarness();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch([mcpDiscovery(), { status: 400, body: {} }], []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      const note = h.notifications.find((n) => n.level === "error");
      expect(note?.message).toContain("registration failed (HTTP 400)");
    });

    it("a non-responding auth server times out instead of hanging the login", async () => {
      vi.useFakeTimers();
      try {
        // The discovery fetch never resolves and ignores the abort signal; the
        // login-path timeout race must still break the turn out of the hang.
        const h = createHarness();
        setupExt(h.pi, { fetchImpl: neverFetch, now: () => 0, waitForCallback: okWaiter });
        const pending = h.runCommand("atlassian", "login");
        await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS);
        await pending;
        const note = h.notifications.find((n) => n.level === "error");
        expect(note?.message).toContain("timed out");
        expect(readAuth()).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("a token exchange that never responds times out — the post-OAuth hang", async () => {
      vi.useFakeTimers();
      try {
        // Discovery + DCR resolve and the browser callback returns, then the
        // token endpoint stops responding: the exact "hung after sign-in
        // completed" report. The token-exchange fetch is timeout-bounded now.
        const h = createHarness();
        const seen: Recorded[] = [];
        setupExt(h.pi, {
          fetchImpl: hangAfter([mcpDiscovery(), mcpRegistration()], seen),
          now: () => 0,
          waitForCallback: okWaiter,
        });
        const pending = h.runCommand("atlassian", "login");
        await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS);
        await pending;
        // discovery + registration + the (hung) token exchange were all attempted.
        expect(seen.length).toBe(3);
        expect(seen[2]?.url).toBe(TOKEN_ENDPOINT);
        const note = h.notifications.find((n) => n.level === "error");
        expect(note?.message).toContain("timed out");
        expect(readAuth()).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("a failed token exchange settles the login (no hang) and reports the error", async () => {
      // The failure path must settle just like success: the callback flow
      // returns, nothing is stored, and an error surfaces (no dangling await).
      const h = createHarness();
      const seen: Recorded[] = [];
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(
          [
            mcpDiscovery(),
            mcpRegistration(),
            { status: 400, body: { error: "invalid_grant", error_description: "bad code" } },
          ],
          seen,
        ),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      expect(seen.length).toBe(3); // flow reached and settled the token exchange
      const note = h.notifications.find((n) => n.level === "error");
      expect(note).toBeDefined();
      expect(readAuth()).toBeUndefined();
    });

    it("never leaks a token into a notification or session entry", async () => {
      const h = createHarness();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(mcpLoginScript(), []),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");
      await h.runCommand("atlassian", "status");
      for (const note of h.notifications) {
        expect(note.message).not.toContain("acc-1");
        expect(note.message).not.toContain("ref-1");
      }
      expect(JSON.stringify(h.entries)).not.toContain("acc-1");
      expect(JSON.stringify(h.entries)).not.toContain("ref-1");
    });

    it("logout clears tokens and status reports the site", async () => {
      const { h } = authedSetup([]);
      await h.runCommand("atlassian", "status");
      expect(h.notifications.at(-1)?.message).toContain("Acme");
      await h.runCommand("atlassian", "logout");
      expect(readAuth()).toBeUndefined();
      await h.runCommand("atlassian", "status");
      expect(h.notifications.at(-1)?.message).toContain("not logged in");
    });
  });

  describe("/atlassian board (Convention-A)", () => {
    it("buildMainRows: logged-out shows a log-in prompt, no scopes/tools rows are lost", () => {
      const rows = buildMainRows(undefined, false);
      expect(rows.map((r) => r.value)).toEqual(["auth", "scopes", "tools"]);
      expect(rows[0]?.label).toBe("Not logged in");
      expect(rows[0]?.description).toContain("log in");
    });

    it("buildMainRows: logged-in shows site/mode/expiry matching describeAuthStatus", () => {
      const auth: StoredAuth = { ...baseAuth(), expires: 1000, scopes: [...READ_SCOPES] };
      const rows = buildMainRows(auth, true);
      expect(rows[0]?.label).toBe("Acme");
      expect(rows[0]?.description).toBe(describeAuthStatus(auth, true));
      expect(rows[0]?.description).toContain("read-only");
    });

    it("buildMainRows: adds a step-up row only when the token cannot write", () => {
      const writeCapableAuth = { ...baseAuth(), scopes: [...READ_SCOPES, ...WRITE_SCOPES] };
      const readOnlyAuth = { ...baseAuth(), scopes: [...READ_SCOPES] };
      expect(buildMainRows(writeCapableAuth, false).map((r) => r.value)).not.toContain("stepup");
      expect(buildMainRows(readOnlyAuth, false).map((r) => r.value)).toContain("stepup");
    });

    it("buildScopeRows lists every granted scope as its own row", () => {
      const auth = { ...baseAuth(), scopes: [...READ_SCOPES, ...WRITE_SCOPES] };
      const rows = buildScopeRows(auth);
      expect(rows.map((r) => r.value)).toEqual([...READ_SCOPES, ...WRITE_SCOPES]);
    });

    it("buildToolRows renders the live tool catalogue", () => {
      const rows = buildToolRows([fakeToolSchema("jira_search"), fakeToolSchema("get_page")]);
      expect(rows.map((r) => r.value)).toEqual(["jira_search", "get_page"]);
      expect(rows[0]?.description).toBe("jira_search description");
    });

    /** Board deps with everything injected; auth/readOnly mutate via `state`. */
    function boardDeps(
      state: { auth: StoredAuth | undefined; readOnly: boolean },
      overrides?: Partial<AtlassianBoardDeps>,
    ): {
      deps: AtlassianBoardDeps;
      notes: Array<{ message: string; type?: string }>;
      renders: number;
    } {
      const notes: Array<{ message: string; type?: string }> = [];
      let renders = 0;
      const deps: AtlassianBoardDeps = {
        listTheme: FAKE_LIST_THEME,
        readState: () => state,
        listTools: () => Promise.resolve([]),
        login: async (write) => {
          state.auth = {
            ...baseAuth(),
            scopes: write ? [...READ_SCOPES, ...WRITE_SCOPES] : [...READ_SCOPES],
          };
        },
        logout: () => {
          state.auth = undefined;
        },
        notify: (message, type) => {
          notes.push({ message, ...(type !== undefined ? { type } : {}) });
        },
        requestRender: () => {
          renders += 1;
        },
        done: () => {},
        ...overrides,
      };
      return { deps, notes, renders };
    }

    it("Enter on the logged-out auth row logs in read-only", async () => {
      const state = { auth: undefined as StoredAuth | undefined, readOnly: false };
      const { deps } = boardDeps(state);
      const board = createAtlassianBoard(deps);
      board.render(60);
      board.handleInput?.("\r"); // enter on the first (auth) row
      await Promise.resolve(); // flush the fire-and-forget login
      await Promise.resolve();
      expect(state.auth).toBeDefined();
      expect(state.auth?.scopes).toEqual([...READ_SCOPES]);
    });

    it("pointer activation runs the same auth action through the shared picker", async () => {
      const state = { auth: undefined as StoredAuth | undefined, readOnly: false };
      const { deps } = boardDeps(state);
      const board = createAtlassianBoard(deps);
      const regions: RenderedRegion[] = [];
      const contextAt = (rowOffset: number, columnOffset: number): RenderContext => ({
        publish: (region): void => {
          regions.push({
            ...region,
            row: region.row + rowOffset,
            column: region.column + columnOffset,
          });
        },
        offset: (rows, columns = 0): RenderContext =>
          contextAt(rowOffset + rows, columnOffset + columns),
      });
      board.render(60, contextAt(0, 0));
      expect(regions[0]?.id).toBe("select-item-0");
      regions[0]?.handlePointer({ kind: "activate", column: 1, row: 0 });
      await Promise.resolve();
      await Promise.resolve();
      expect(state.auth).toBeDefined();
    });

    it("keeps the shared picker and inline legend within 20 columns", () => {
      const state = { auth: { ...baseAuth() } as StoredAuth | undefined, readOnly: false };
      const { deps } = boardDeps(state);
      const lines = createAtlassianBoard(deps).render(20);
      expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    });

    it("write step-up row calls login(write: true)", async () => {
      const state = {
        auth: { ...baseAuth(), scopes: [...READ_SCOPES] } as StoredAuth | undefined,
        readOnly: false,
      };
      let loginWrite: boolean | undefined;
      const { deps } = boardDeps(state, {
        login: async (write) => {
          loginWrite = write;
          state.auth = { ...baseAuth(), scopes: [...READ_SCOPES, ...WRITE_SCOPES] };
        },
      });
      const board = createAtlassianBoard(deps);
      board.render(60); // rows: auth, scopes, tools, stepup
      board.handleInput?.("[B"); // down
      board.handleInput?.("[B"); // down
      board.handleInput?.("[B"); // down → stepup row
      board.handleInput?.("\r");
      await Promise.resolve();
      await Promise.resolve();
      expect(loginWrite).toBe(true);
      expect(state.auth?.scopes).toEqual([...READ_SCOPES, ...WRITE_SCOPES]);
    });

    it("scopes row drills in to the full scope list; Esc returns without closing", () => {
      const state = {
        auth: { ...baseAuth(), scopes: [...READ_SCOPES] } as StoredAuth | undefined,
        readOnly: false,
      };
      let doneCalled = false;
      const { deps } = boardDeps(state, {
        done: () => {
          doneCalled = true;
        },
      });
      const board = createAtlassianBoard(deps);
      board.handleInput?.("[B"); // down → scopes row
      board.handleInput?.("\r"); // drill in
      expect(board.render(60).join("\n")).toContain(READ_SCOPES[0]);
      board.handleInput?.(""); // esc → back to main, not closed
      expect(doneCalled).toBe(false);
      expect(board.render(60).join("\n")).toContain("Scopes");
    });

    it("tools row: mcpListTools is not called until the row is entered (lazy fetch)", async () => {
      const state = { auth: { ...baseAuth() } as StoredAuth | undefined, readOnly: false };
      let listToolsCalls = 0;
      const { deps } = boardDeps(state, {
        listTools: () => {
          listToolsCalls += 1;
          return Promise.resolve([fakeToolSchema("jira_search")]);
        },
      });
      const board = createAtlassianBoard(deps);
      board.render(60); // board open, no fetch yet
      expect(listToolsCalls).toBe(0);
      board.handleInput?.("[B"); // down
      board.handleInput?.("[B"); // down → tools row
      board.handleInput?.("\r"); // drill in, fetch fires now
      await Promise.resolve();
      await Promise.resolve();
      expect(listToolsCalls).toBe(1);
      expect(board.render(60).join("\n")).toContain("jira_search");
    });

    it("esc on the main view closes the board (done)", () => {
      const state = { auth: undefined as StoredAuth | undefined, readOnly: false };
      let doneCalled = false;
      const { deps } = boardDeps(state, {
        done: () => {
          doneCalled = true;
        },
      });
      const board = createAtlassianBoard(deps);
      board.handleInput?.("");
      expect(doneCalled).toBe(true);
    });

    it("'l' logs out from the main view and refreshes the auth row", () => {
      const state = { auth: { ...baseAuth() } as StoredAuth | undefined, readOnly: false };
      const { deps } = boardDeps(state);
      const board = createAtlassianBoard(deps);
      board.handleInput?.("l");
      expect(state.auth).toBeUndefined();
      expect(board.render(60).join("\n")).toContain("Not logged in");
    });

    it("clicking the logout row logs out and refreshes the auth row", () => {
      const state = { auth: { ...baseAuth() } as StoredAuth | undefined, readOnly: false };
      const { deps } = boardDeps(state);
      const board = createAtlassianBoard(deps);
      const regions: RenderedRegion[] = [];
      const context: RenderContext = {
        publish: (region): void => {
          regions.push(region);
        },
        offset: () => context,
      };

      board.render(60, context);
      const logoutRow = regions.find((region) => region.id === "select-item-3");
      expect(logoutRow).toBeDefined();
      logoutRow?.handlePointer({ kind: "activate", column: 1, row: 3 });
      expect(state.auth).toBeUndefined();
      expect(board.render(60).join("\n")).toContain("Not logged in");
    });
  });

  describe("withdrawn client-id login path", () => {
    it("cannot be configured with a user-supplied client id: config.json is deleted, never read", async () => {
      const h = createHarness();
      seedWithdrawnConfig({ clientSecret: "shh" });
      const seen: Recorded[] = [];
      setupExt(h.pi, {
        fetchImpl: scriptedFetch(mcpLoginScript(), seen),
        now: () => 0,
        waitForCallback: okWaiter,
      });
      await h.runCommand("atlassian", "login");

      // Discovery first, then DCR: the seeded clientId never reaches the wire.
      expect(seen[0]?.url).toBe(MCP_METADATA_URL);
      expect(seen[1]?.url).toBe(REGISTER_ENDPOINT);
      expect(seen.some((r) => (r.body ?? "").includes("test-client"))).toBe(false);
      expect(authorizeUrl(h).searchParams.get("client_id")).toBe("dcr-client-1");
      expect(readAuth()?.clientId).toBe("dcr-client-1");
      expect(existsSync(configPath())).toBe(false);
    });

    it("deletes the client secret an older build migrated into the keyring", async () => {
      const h = createHarness();
      seedWithdrawnConfig();
      const store = fakeCredentialStore();
      await store.set("sypi-atlassian", "legacy3lo-client-secret", "shh");
      setupExt(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0, store });
      await h.runCommand("atlassian", "status");

      expect(store.data.has("legacy3lo-client-secret")).toBe(false);
      expect(h.notifications.some((n) => n.message.includes("stored client secret"))).toBe(true);
    });

    it("discards tokens the withdrawn path minted rather than orphaning them", async () => {
      const h = createHarness();
      // Pre-DCR shape: no clientId, no tokenUrl, so it cannot be refreshed and
      // is bound to a transport this extension no longer speaks.
      writeFileSync(
        authStorePath(),
        JSON.stringify({ access: "acc-old", cloudId: "cloud-1", siteUrl: SITE, siteName: "Acme" }),
      );
      expect(storedAuthKind()).toBe("self-registered");
      expect(readAuth()).toBeUndefined();

      setupExt(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      // The token gate saw no usable login, so the tool never registered.
      expect(h.tools.has("atlassian")).toBe(false);
      await h.runCommand("atlassian", "status");

      expect(existsSync(authStorePath())).toBe(false);
      expect(h.notifications.some((n) => n.message.includes("log in again"))).toBe(true);
      expect(h.notifications.at(-1)?.message).toContain("not logged in");
    });

    it("says nothing when there is no withdrawn state to remove", async () => {
      const { h } = authedSetup([]);
      await h.runCommand("atlassian", "status");
      expect(h.notifications.some((n) => n.message.includes("withdrawn"))).toBe(false);
    });

    it("keeps working when the keyring is unreachable", async () => {
      const h = createHarness();
      seedWithdrawnConfig();
      setupExt(h.pi, {
        fetchImpl: scriptedFetch([], []),
        now: () => 0,
        store: fakeCredentialStore({ unavailable: true }),
      });
      await h.runCommand("atlassian", "status");

      // The file half still goes; the keyring half retries next run.
      expect(existsSync(configPath())).toBe(false);
      expect(h.notifications.at(-1)?.message).toContain("not logged in");
    });

    it("purges directly, reporting only what it found", async () => {
      createHarness();
      const store = fakeCredentialStore();
      expect(await purgeSelfRegisteredCredentials(store)).toEqual({
        configFile: false,
        keyringSecret: false,
        tokens: false,
      });
      seedWithdrawnConfig();
      await store.set("sypi-atlassian", "legacy3lo-client-secret", "shh");
      expect(await purgeSelfRegisteredCredentials(store)).toEqual({
        configFile: true,
        keyringSecret: true,
        tokens: false,
      });
    });
  });

  describe("MCP ops (DCR tokens route over streamable-http, never REST)", () => {
    it("jira_search calls searchJiraIssuesUsingJql with cloudId after the handshake", async () => {
      const { h, seen } = authedSetup(
        [
          mcpInit({ "mcp-session-id": "sess-1" }),
          mcpAck(),
          mcpToolText(
            2,
            JSON.stringify({
              issues: [
                {
                  key: "X-1",
                  fields: {
                    summary: "Fix login bug",
                    status: { name: "In Progress" },
                    issuetype: { name: "Bug" },
                    assignee: { displayName: "Jarod" },
                  },
                },
              ],
            }),
          ),
        ],
        { auth: baseAuth() },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "project = X" });
      expect(result.isError).toBeFalsy();
      expect(seen[0]?.url).toBe(MCP_ENDPOINT);
      expect(dig(jsonBody(seen[0]), "method")).toBe("initialize");
      // The server-issued session id is echoed on every subsequent request.
      expect(seen[1]?.headers["Mcp-Session-Id"]).toBe("sess-1");
      expect(seen[2]?.headers["Mcp-Session-Id"]).toBe("sess-1");
      expect(seen[2]?.headers["Authorization"]).toBe("Bearer acc-1");
      const call = jsonBody(seen[2]);
      expect(dig(call, "method")).toBe("tools/call");
      expect(dig(call, "params", "name")).toBe("searchJiraIssuesUsingJql");
      expect(dig(call, "params", "arguments", "cloudId")).toBe("cloud-1");
      expect(dig(call, "params", "arguments", "jql")).toBe("project = X");
      // Required by the live Rovo MCP server (pilot 2026-07-14).
      expect(dig(call, "params", "arguments", "searchResultMode")).toBe("issues");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("1 issue(s)");
      expect(text).toContain("X-1  [In Progress] Bug  Fix login bug  @Jarod");
      expect(text).not.toContain("{");
    });

    it("/atlassian tools dumps the live tool schemas (ground-truth introspection)", async () => {
      const { h } = authedSetup(
        [
          mcpInit({ "mcp-session-id": "sess-1" }),
          mcpAck(),
          rpcResult(2, {
            tools: [
              {
                name: "getJiraIssue",
                description: "Get a Jira issue",
                inputSchema: {
                  required: ["cloudId", "issueIdOrKey"],
                  properties: {
                    cloudId: { type: "string" },
                    issueIdOrKey: { type: "string" },
                    fields: { type: "array", items: { type: "string" } },
                    expand: { type: "string" },
                  },
                },
              },
            ],
          }),
        ],
        { auth: baseAuth() },
      );
      await h.runCommand("atlassian", "tools");
      const note = h.notifications.findLast((n) => n.message.includes("Atlassian MCP tools"));
      expect(note?.message).toContain("getJiraIssue");
      // Types are shown so call sites match the exact shape (string vs array).
      expect(note?.message).toContain("required: cloudId:string, issueIdOrKey:string");
      expect(note?.message).toContain("fields:array<string>");
      expect(note?.message).toContain("expand:string");
    });

    it("parses an SSE-framed tools/call response (multi-field events, keep-alives)", async () => {
      const message = {
        jsonrpc: "2.0",
        id: 2,
        result: {
          content: [{ type: "text", text: JSON.stringify({ issues: [] }) }],
          isError: false,
        },
      };
      const { h } = authedSetup(
        [
          mcpInit(),
          mcpAck(),
          {
            status: 200,
            sse: `: keep-alive\nevent: message\ndata: ${JSON.stringify(message)}\n\n`,
          },
        ],
        { auth: baseAuth() },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("no issues match");
    });

    it("a 401 mid-session refreshes, re-initializes, and retries the call", async () => {
      const { h, seen } = authedSetup(
        [
          { status: 401 }, // initialize rejected: token no longer valid
          {
            status: 200,
            body: { access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 },
          },
          mcpInit(),
          mcpAck(),
          mcpToolText(2, JSON.stringify({ issues: [] })),
        ],
        { auth: { ...baseAuth(), scopes: [...READ_SCOPES, ...WRITE_SCOPES] } },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("no issues match");
      expect(seen[1]?.url).toBe(TOKEN_ENDPOINT);
      expect(seen[1]?.body).toContain("grant_type=refresh_token");
      expect(seen[1]?.body).toContain("refresh_token=ref-1");
      expect(seen[1]?.body).toContain("client_id=dcr-client-1");
      expect(seen[2]?.headers["Authorization"]).toBe("Bearer acc-2");
      // Rotating refresh: the NEWEST tokens persist, client identity intact.
      const auth = readAuth();
      expect(auth?.access).toBe("acc-2");
      expect(auth?.refresh).toBe("ref-2");
      expect(auth?.clientId).toBe("dcr-client-1");
      expect(auth?.tokenUrl).toBe(TOKEN_ENDPOINT);
    });

    it("write ops route over MCP too (addCommentToJiraIssue)", async () => {
      const { h, seen } = authedSetup([mcpInit(), mcpAck(), mcpToolText(2, "{}")], {
        auth: baseAuth(),
      });
      const result = await h.callTool("atlassian", { op: "comment", key: "X-1", body: "hello" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("commented on X-1");
      const call = jsonBody(seen[2]);
      expect(dig(call, "params", "name")).toBe("addCommentToJiraIssue");
      expect(dig(call, "params", "arguments", "issueIdOrKey")).toBe("X-1");
      expect(dig(call, "params", "arguments", "commentBody")).toBe("hello");
      expect(dig(call, "params", "arguments", "cloudId")).toBe("cloud-1");
    });

    it("a tool-level isError surfaces as a compact error", async () => {
      const { h } = authedSetup(
        [
          mcpInit(),
          mcpAck(),
          rpcResult(2, {
            content: [{ type: "text", text: "Issue does not exist" }],
            isError: true,
          }),
        ],
        { auth: baseAuth() },
      );
      const result = await h.callTool("atlassian", { op: "get_issue", key: "X-404" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("Issue does not exist");
    });

    it("HTTP failures never leak the bearer into the tool result", async () => {
      const { h } = authedSetup([{ status: 500 }], { auth: baseAuth() });
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("HTTP 500");
      expect(result.content[0]?.text).not.toContain("acc-1");
      expect(result.content[0]?.text).not.toContain("ref-1");
    });

    it("a non-responding endpoint rejects on the timeout instead of hanging", async () => {
      vi.useFakeTimers();
      try {
        // Worst case: a transport that never resolves AND ignores the abort
        // signal; the timeout race must still break the turn out of the hang.
        const { h } = authedSetup([], { auth: baseAuth(), deps: { fetchImpl: neverFetch } });
        const pending = h.callTool("atlassian", { op: "jira_search", jql: "x" });
        await vi.advanceTimersByTimeAsync(MCP_TIMEOUT_MS);
        const result = await pending;
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain("timed out");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("Jira ops (rendering + validation over MCP)", () => {
    it("get_issue flattens an ADF description", async () => {
      const { h } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(
          2,
          JSON.stringify({
            key: "X-1",
            fields: {
              summary: "Fix login bug",
              status: { name: "In Progress" },
              issuetype: { name: "Bug" },
              priority: { name: "High" },
              assignee: { displayName: "Jarod" },
              labels: ["auth", "urgent"],
              updated: "2026-07-01T10:00:00.000Z",
              description: {
                type: "doc",
                version: 1,
                content: [
                  { type: "paragraph", content: [{ type: "text", text: "line one" }] },
                  { type: "paragraph", content: [{ type: "text", text: "line two" }] },
                ],
              },
            },
          }),
        ),
      ]);
      const result = await h.callTool("atlassian", { op: "get_issue", key: "X-1" });
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("X-1  Bug  [In Progress]  prio: High");
      expect(text).toContain("labels: auth, urgent");
      expect(text).toContain("line one\nline two");
      expect(text).not.toContain(String.fromCharCode(34) + "type" + String.fromCharCode(34));
    });

    it("get_issue renders comments + status history and a plain-string description", async () => {
      const { h, seen } = authedSetup([
        mcpInit({ "mcp-session-id": "sess-1" }),
        mcpAck(),
        mcpToolText(
          2,
          JSON.stringify({
            key: "MEM-1",
            fields: {
              summary: "Family Sharing",
              status: { name: "In Solutions QA" },
              issuetype: { name: "Story" },
              assignee: { displayName: "Eric" },
              // MCP may return description as already-rendered text, not ADF.
              description: "Enable/disable the delegation feature.",
              comment: {
                comments: [
                  {
                    author: { displayName: "Aidan" },
                    created: "2026-07-10T09:00:00.000Z",
                    body: "Looks good to me.",
                  },
                  {
                    author: { displayName: "Eric" },
                    created: "2026-07-12T11:00:00.000Z",
                    body: {
                      type: "doc",
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: "Approved for QA." }],
                        },
                      ],
                    },
                  },
                ],
              },
            },
            changelog: {
              histories: [
                {
                  author: { displayName: "Manager Jane" },
                  created: "2026-07-11T08:00:00.000Z",
                  items: [
                    { field: "status", fromString: "In Review", toString: "In Solutions QA" },
                  ],
                },
              ],
            },
          }),
        ),
      ]);
      const result = await h.callTool("atlassian", { op: "get_issue", key: "MEM-1" });
      const call = jsonBody(seen[2]);
      expect(dig(call, "params", "name")).toBe("getJiraIssue");
      expect(dig(call, "params", "arguments", "expand")).toBe("changelog");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("Enable/disable the delegation feature."); // plain-string description
      expect(text).toContain("comments (2):");
      expect(text).toContain("— Aidan (2026-07-10): Looks good to me.");
      expect(text).toContain("— Eric (2026-07-12): Approved for QA."); // ADF comment flattened
      expect(text).toContain("status history (who moved it):");
      expect(text).toContain("— Manager Jane (2026-07-11): In Review → In Solutions QA");
    });

    it("create_issue sends the issue fields and returns the browse link", async () => {
      const { h, seen } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(2, JSON.stringify({ key: "X-9" })),
      ]);
      const result = await h.callTool("atlassian", {
        op: "create_issue",
        project: "X",
        summary: "New thing",
        description: "does stuff",
      });
      const args = dig(jsonBody(seen[2]), "params", "arguments");
      expect(dig(args, "projectKey")).toBe("X");
      expect(dig(args, "issueTypeName")).toBe("Task");
      expect(dig(args, "description")).toBe("does stuff");
      expect(result.content[0]?.text).toBe("created X-9  " + SITE + "/browse/X-9");
    });

    it("update_issue requires something to update", async () => {
      const { h, seen } = authedSetup([]);
      const result = await h.callTool("atlassian", { op: "update_issue", key: "X-1" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("nothing to update");
      expect(seen.length).toBe(0);
    });

    it("update_issue merges summary and raw fields, ADF-wrapping the description", async () => {
      const { h, seen } = authedSetup([mcpInit(), mcpAck(), mcpToolText(2, "{}")]);
      const result = await h.callTool("atlassian", {
        op: "update_issue",
        key: "X-1",
        summary: "Renamed",
        description: "why",
        fields: { labels: ["a"] },
      });
      const fields = dig(jsonBody(seen[2]), "params", "arguments", "fields");
      expect(dig(fields, "summary")).toBe("Renamed");
      expect(dig(fields, "labels")).toEqual(["a"]);
      expect(dig(fields, "description", "type")).toBe("doc");
      expect(result.content[0]?.text).toBe("updated X-1");
    });

    it("transition resolves a name to an id and sends it", async () => {
      const { h, seen } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(
          2,
          JSON.stringify({ transitions: [{ id: "31", name: "Done", to: { name: "Done" } }] }),
        ),
        mcpToolText(3, "{}"),
      ]);
      const result = await h.callTool("atlassian", {
        op: "transition",
        key: "X-1",
        transition: "done",
      });
      expect(dig(jsonBody(seen[2]), "params", "name")).toBe("getTransitionsForJiraIssue");
      const args = dig(jsonBody(seen[3]), "params", "arguments");
      expect(dig(args, "transition", "id")).toBe("31");
      expect(result.content[0]?.text).toBe("X-1 transitioned to Done");
    });

    it("transition lists available names when no match", async () => {
      const { h } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(2, JSON.stringify({ transitions: [{ id: "1", name: "To Do" }] })),
      ]);
      const result = await h.callTool("atlassian", {
        op: "transition",
        key: "X-1",
        transition: "Shipped",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("available: To Do");
    });
  });

  describe("Confluence ops (rendering + validation over MCP)", () => {
    it("confluence_search renders compact lines", async () => {
      const { h, seen } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(
          2,
          JSON.stringify({
            results: [
              {
                id: "123",
                title: "Runbook",
                space: { key: "ENG" },
                version: { when: "2026-07-01T00:00:00Z" },
              },
            ],
          }),
        ),
      ]);
      const result = await h.callTool("atlassian", {
        op: "confluence_search",
        cql: "text ~ " + String.fromCharCode(34) + "runbook" + String.fromCharCode(34),
        limit: 5,
      });
      expect(dig(jsonBody(seen[2]), "params", "arguments", "limit")).toBe(5);
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("1 page(s)");
      expect(text).toContain("123  Runbook  (ENG)  2026-07-01");
    });

    it("get_page strips storage-format markup", async () => {
      const { h } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(
          2,
          JSON.stringify({
            id: "123",
            title: "Runbook",
            space: { key: "ENG" },
            version: { number: 4, when: "2026-07-01T00:00:00Z" },
            body: { storage: { value: "<p>Hello <b>world</b></p><p>Second &amp; more</p>" } },
          }),
        ),
      ]);
      const result = await h.callTool("atlassian", { op: "get_page", id: "123" });
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("123  Runbook  (ENG)  v4");
      expect(text).toContain("Hello world\nSecond & more");
      expect(text).not.toContain("<p>");
    });

    it("create_page sends the space, body, and parent", async () => {
      const { h, seen } = authedSetup([
        mcpInit(),
        mcpAck(),
        mcpToolText(2, JSON.stringify({ id: "77" })),
      ]);
      const result = await h.callTool("atlassian", {
        op: "create_page",
        space: "ENG",
        title: "New page",
        body: "<p>hi</p>",
        parent: "70",
      });
      const args = dig(jsonBody(seen[2]), "params", "arguments");
      expect(dig(args, "spaceId")).toBe("ENG");
      expect(dig(args, "parentId")).toBe("70");
      expect(dig(args, "body")).toBe("<p>hi</p>");
      expect(result.content[0]?.text).toBe(
        "created page 77 " + String.fromCharCode(34) + "New page" + String.fromCharCode(34),
      );
    });

    it("update_page refuses a title-only edit the server would reject", async () => {
      const { h, seen } = authedSetup([]);
      const result = await h.callTool("atlassian", { op: "update_page", id: "77", title: "Old" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("requires body");
      expect(seen.length).toBe(0);
    });

    it("update_page sends the full new body", async () => {
      const { h, seen } = authedSetup([mcpInit(), mcpAck(), mcpToolText(2, "{}")]);
      const result = await h.callTool("atlassian", {
        op: "update_page",
        id: "77",
        body: "<p>new</p>",
      });
      const args = dig(jsonBody(seen[2]), "params", "arguments");
      expect(dig(args, "pageId")).toBe("77");
      expect(dig(args, "body")).toBe("<p>new</p>");
      expect(result.content[0]?.text).toBe("updated page 77");
    });
  });

  describe("token lifecycle", () => {
    it("refreshes proactively when expiring and persists rotated tokens", async () => {
      const { h, seen } = authedSetup(
        [
          {
            status: 200,
            body: { access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 },
          },
          mcpInit(),
          mcpAck(),
          mcpToolText(2, JSON.stringify({ issues: [] })),
        ],
        { auth: { ...baseAuth(), expires: 1_000 }, deps: { now: () => 500_000 } },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(seen[0]?.url).toBe(TOKEN_ENDPOINT);
      expect(seen[0]?.body).toContain("grant_type=refresh_token");
      expect(seen[0]?.body).toContain("refresh_token=ref-1");
      expect(seen[0]?.body).toContain("client_id=dcr-client-1");
      expect(seen[0]?.body).not.toContain("client_secret");
      expect(seen[3]?.headers["Authorization"]).toBe("Bearer acc-2");
      expect(readAuth()?.access).toBe("acc-2");
      expect(readAuth()?.refresh).toBe("ref-2");
    });

    it("keeps the old refresh token when a rotation returns none", async () => {
      const { h } = authedSetup(
        [
          { status: 200, body: { access_token: "acc-3", expires_in: 3600 } },
          mcpInit(),
          mcpAck(),
          mcpToolText(2, JSON.stringify({ issues: [] })),
        ],
        { auth: { ...baseAuth(), expires: 1_000 }, deps: { now: () => 500_000 } },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("no issues match");
      expect(readAuth()?.access).toBe("acc-3");
      expect(readAuth()?.refresh).toBe("ref-1");
    });

    it("retries once after a mid-session 401, refreshing with the stored DCR client", async () => {
      const h = createHarness();
      writeAuth({ ...baseAuth(), scopes: [...READ_SCOPES] });
      const seen: Recorded[] = [];
      const fetchImpl = scriptedFetch(
        [
          { status: 401, body: {} }, // MCP initialize rejected
          {
            status: 200,
            body: { access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 },
          },
          mcpInit(),
          mcpAck(),
          mcpToolText(2, JSON.stringify({ issues: [] })),
        ],
        seen,
      );
      setupExt(h.pi, { fetchImpl, now: () => 0 });
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(seen[1]?.url).toBe(TOKEN_ENDPOINT);
      expect(seen[1]?.body).toContain("grant_type=refresh_token");
      expect(seen[1]?.body).toContain("client_id=dcr-client-1");
      expect(seen[1]?.body).not.toContain("client_secret");
      // RFC 8707: an MCP-flow refresh re-states the resource so the rotated
      // token keeps the same audience binding.
      expect(new URLSearchParams(seen[1]?.body ?? "").get("resource")).toBe(MCP_ENDPOINT);
      // rotation-safe: new tokens persisted WITH the client identity + scopes
      const auth = readAuth();
      expect(auth?.access).toBe("acc-2");
      expect(auth?.refresh).toBe("ref-2");
      expect(auth?.clientId).toBe("dcr-client-1");
      expect(auth?.tokenUrl).toBe(TOKEN_ENDPOINT);
      expect(auth?.scopes).toEqual([...READ_SCOPES]);
    });

    it("fails with a login hint when expired and unrefreshable", async () => {
      const auth = baseAuth();
      delete auth.refresh;
      const { h, seen } = authedSetup([], {
        auth: { ...auth, expires: 1_000 },
        deps: { now: () => 500_000 },
      });
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("/atlassian login");
      expect(seen.length).toBe(0);
    });
  });

  describe("text codecs", () => {
    it("textToAdf splits blank-line paragraphs", () => {
      const doc = textToAdf("a\n\nb");
      expect(dig(doc, "content", "1", "content", "0", "text")).toBe("b");
    });

    it("storageToText decodes entities and drops tags", () => {
      expect(storageToText("<h1>T</h1><p>a &lt;b&gt;</p>")).toBe("T\na <b>");
    });

    it("truncate reports how much was cut", () => {
      expect(truncate("abcdef", 3)).toBe("abc… (+3 more chars)");
      expect(truncate("abc", 3)).toBe("abc");
    });
  });

  describe("model-facing bound (no raw dump reaches the model)", () => {
    it("jira_search caps a huge result set and clips long summaries", async () => {
      const issues = Array.from({ length: 300 }, (_, i) => ({
        key: `X-${i}`,
        fields: { summary: "s".repeat(500), status: { name: "Open" } },
      }));
      const { h } = authedSetup([mcpInit(), mcpAck(), mcpToolText(2, JSON.stringify({ issues }))], {
        auth: baseAuth(),
      });
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("300 issue(s) (showing 25)");
      // head + at most 25 rows; the server's 300 never all reach the model.
      expect(text.split("\n").length).toBeLessThanOrEqual(26);
      expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
      // each summary is clipped well below its 500-char source.
      expect(text).not.toContain("s".repeat(200));
    });

    it("confluence_search caps a huge result set", async () => {
      const results = Array.from({ length: 200 }, (_, i) => ({
        id: `${i}`,
        title: "t".repeat(400),
      }));
      const { h } = authedSetup(
        [mcpInit(), mcpAck(), mcpToolText(2, JSON.stringify({ results }))],
        {
          auth: baseAuth(),
        },
      );
      const result = await h.callTool("atlassian", { op: "confluence_search", cql: "x" });
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("200 page(s) (showing 25)");
      expect(text.split("\n").length).toBeLessThanOrEqual(26);
      expect(text).not.toContain("t".repeat(200));
    });

    it("a non-JSON tool payload is truncated, never dumped raw", async () => {
      const blob = "X".repeat(50_000);
      const { h } = authedSetup([mcpInit(), mcpAck(), mcpToolText(2, blob)], { auth: baseAuth() });
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      const text = result.content[0]?.text ?? "";
      expect(text.length).toBeLessThan(2_000);
      expect(text).toContain("more chars");
    });

    it("boundResult is the final ceiling on any op's returned text", () => {
      expect(boundResult("short")).toBe("short");
      const capped = boundResult("a".repeat(MAX_RESULT_CHARS + 5_000));
      expect(capped.length).toBeLessThan(MAX_RESULT_CHARS + 100);
      expect(capped).toContain("truncated");
    });

    it("the tool self-frames its result (renderShell + renderCall + renderResult wired)", () => {
      const { h } = authedSetup([], { auth: baseAuth() });
      const tool = h.tools.get("atlassian") as unknown as Record<string, unknown>;
      expect(tool["renderShell"]).toBe("self");
      expect(typeof tool["renderCall"]).toBe("function");
      expect(typeof tool["renderResult"]).toBe("function");
    });
  });

  describe("result card (shared core tool card)", () => {
    /** Build a settled card through core's shared assembler with atlassian's spec. */
    function card(
      args: unknown,
      text: string,
      opts: { isError?: boolean; expanded?: boolean } = {},
    ): string {
      const input: CardInput = {
        text,
        diff: undefined,
        target: atlassianSpec.target(args),
        isError: opts.isError ?? false,
        expanded: opts.expanded ?? false,
        durationMs: undefined,
      };
      return renderToolCard("atlassian", atlassianSpec, input, 120, cardTheme).join("\n");
    }

    it("opOf / describeCall / resultText read the call + result shape", () => {
      expect(opOf({ op: "jira_search" })).toBe("jira_search");
      expect(opOf(null)).toBe("");
      expect(describeCall({ op: "jira_search", jql: "project = X" })).toBe("project = X");
      expect(describeCall({ op: "get_issue", key: "X-1" })).toBe("X-1");
      expect(resultText([{ type: "text", text: "hi" }])).toBe("hi");
      expect(resultText([{ type: "image" }])).toBe("");
    });

    it("collapsed card summarizes in the header and hides the body behind click", () => {
      const rendered = card(
        { op: "jira_search", jql: "project = X" },
        "3 issue(s)\nAAA\nBBB\nCCC\nDDD",
      );
      expect(rendered).toContain("atlassian");
      expect(rendered).toContain("jira_search"); // header target
      expect(rendered).toContain("3 issue(s)"); // the header summary line
      // Shared chrome collapses success to header + footer only; body hidden.
      expect(rendered).not.toContain("AAA");
      expect(rendered).not.toContain("DDD");
      expect(rendered).toContain("click to expand");
    });

    it("expanded card shows the full (already-bounded) payload, no hint", () => {
      const rendered = card(
        { op: "jira_search", jql: "project = X" },
        "3 issue(s)\nAAA\nBBB\nCCC\nDDD",
        { expanded: true },
      );
      expect(rendered).toContain("AAA");
      expect(rendered).toContain("DDD");
      // The first line is the header summary, not repeated in the body.
      expect(rendered).not.toContain("click to expand");
    });

    it("error card carries the failure line as its summary", () => {
      const rendered = card({ op: "get_issue", key: "X-404" }, "Jira issue X-404 not found", {
        isError: true,
      });
      expect(rendered).toContain("get_issue");
      expect(rendered).toContain("not found");
    });

    it("in-flight line shows the op + target while a call runs", () => {
      const line = renderCallLine(
        "atlassian",
        atlassianSpec,
        atlassianSpec.target({ op: "jira_search", jql: "project = X" }),
        cardTheme,
      );
      expect(line).toContain("atlassian");
      expect(line).toContain("jira_search");
      expect(line).toContain("project = X");
      expect(line).toContain("…");
    });
  });
});
