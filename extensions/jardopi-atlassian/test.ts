import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  writeProfile,
  writeState,
  type AuthCodeCallbackWaiter,
  type Profile,
} from "../../core/index.ts";
import extension, {
  READ_OPS,
  resolveAtlassianMode,
  setup,
  WRITE_OPS,
  type AtlassianDeps,
} from "./index.ts";
import {
  ATLASSIAN_API_BASE,
  ATLASSIAN_AUTH_URL,
  ATLASSIAN_TOKEN_URL,
  configPath,
  DEFAULT_SCOPES,
  readAuth,
  storageToText,
  textToAdf,
  truncate,
  writeAuth,
  type StoredAuth,
} from "./api.ts";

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
}

function scriptedFetch(script: Scripted[], seen: Recorded[]): typeof fetch {
  return async (input, init) => {
    const next = script.shift();
    if (next === undefined) throw new Error(`scripted fetch exhausted for ${String(input)}`);
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers as Record<string, string> | undefined) ?? {},
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (next.status === 204) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status });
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

function seedConfig(extra?: Record<string, unknown>): void {
  writeFileSync(configPath(), JSON.stringify({ clientId: "test-client", ...extra }));
}

function baseAuth(): StoredAuth {
  return { access: "acc-1", refresh: "ref-1", cloudId: "cloud-1", siteUrl: SITE, siteName: "Acme" };
}

const okWaiter: AuthCodeCallbackWaiter = (_uri, state) =>
  Promise.resolve({ code: "auth-1", state });

const badWaiter: AuthCodeCallbackWaiter = () => Promise.resolve({ code: "auth-1", state: "WRONG" });

/** Seed a profile whose `atlassian` extra key is `setting`, then activate it. */
function seedProfile(setting: unknown): void {
  const profile: Profile = { name: "work" };
  (profile as unknown as Record<string, unknown>)["atlassian"] = setting;
  writeProfile(profile);
  writeState({ activeProfile: "work" });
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
  options?: { auth?: StoredAuth; deps?: Partial<AtlassianDeps>; profileAtlassian?: unknown },
): { h: Harness; seen: Recorded[] } {
  const h = createHarness();
  seedConfig();
  writeAuth(options?.auth ?? baseAuth());
  if (options?.profileAtlassian !== undefined) seedProfile(options.profileAtlassian);
  const seen: Recorded[] = [];
  setup(h.pi, { fetchImpl: scriptedFetch(script, seen), now: () => 0, ...options?.deps });
  return { h, seen };
}

describe("jardopi-atlassian", () => {
  it("pins endpoints to Atlassian hosts and asks for offline_access", () => {
    expect(ATLASSIAN_AUTH_URL.startsWith("https://auth.atlassian.com/")).toBe(true);
    expect(ATLASSIAN_TOKEN_URL.startsWith("https://auth.atlassian.com/")).toBe(true);
    expect(ATLASSIAN_API_BASE).toBe("https://api.atlassian.com");
    expect(DEFAULT_SCOPES).toContain("offline_access");
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });

  describe("gating", () => {
    it("hides the tool when no tokens are stored, but registers the command", () => {
      const h = createHarness();
      setup(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      expect(h.tools.has("atlassian")).toBe(false);
      expect(h.commands.has("atlassian")).toBe(true);
    });

    it("registers the tool when tokens are present in jardopi state", () => {
      const h = createHarness();
      writeAuth(baseAuth());
      setup(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
      expect(h.tools.has("atlassian")).toBe(true);
    });

    it("stays hidden when the active profile sets atlassian:false", () => {
      const h = createHarness();
      writeAuth(baseAuth());
      const profile: Profile = { name: "no-atlassian" };
      (profile as unknown as Record<string, unknown>)["atlassian"] = false;
      writeProfile(profile);
      writeState({ activeProfile: "no-atlassian" });
      setup(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0 });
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
      seedProfile(true);
      expect(resolveAtlassianMode()).toEqual({ enabled: true, readOnly: false });
    });

    it("treats boolean false as disabled", () => {
      createHarness();
      seedProfile(false);
      expect(resolveAtlassianMode()).toEqual({ enabled: false, readOnly: false });
    });

    it("reads read-only mode from the object form", () => {
      createHarness();
      seedProfile({ readOnly: true });
      expect(resolveAtlassianMode()).toEqual({ enabled: true, readOnly: true });
    });

    it("honors an explicit enabled + readOnly object", () => {
      createHarness();
      seedProfile({ enabled: true, readOnly: false });
      expect(resolveAtlassianMode()).toEqual({ enabled: true, readOnly: false });
    });

    it("falls back to enabled read-write on an unrecognized scalar shape", () => {
      createHarness();
      seedProfile("weird");
      expect(resolveAtlassianMode()).toEqual({ enabled: true, readOnly: false });
    });

    it("fails safe to read-only on a malformed object (quoted-boolean readOnly)", () => {
      createHarness();
      seedProfile({ readOnly: "true" });
      expect(resolveAtlassianMode()).toEqual({ enabled: true, readOnly: true });
    });

    it("still honors a valid enabled:false when another field is malformed", () => {
      createHarness();
      seedProfile({ enabled: false, readOnly: 1 });
      expect(resolveAtlassianMode()).toEqual({ enabled: false, readOnly: true });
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
      const { h, seen } = authedSetup([{ status: 200, body: { issues: [] } }], {
        profileAtlassian: { readOnly: true },
      });
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("no issues match");
      expect(seen[0]?.url).toContain("/search/jql?");
    });

    it("read-write mode dispatches write ops normally", async () => {
      const { h } = authedSetup([{ status: 201, body: { key: "X-9" } }], {
        profileAtlassian: { enabled: true },
      });
      const result = await h.callTool("atlassian", {
        op: "create_issue",
        project: "X",
        summary: "New thing",
      });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe(`created X-9  ${SITE}/browse/X-9`);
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
      seedProfile({ readOnly: true });
      await h.runCommand("atlassian", "status");
      expect(h.notifications.at(-1)?.message).toContain("read-write");
    });
  });

  describe("/atlassian login (OAuth 3LO, offline)", () => {
    it("runs the PKCE authorization-code flow and stores tokens + site", async () => {
      const h = createHarness();
      seedConfig();
      const seen: Recorded[] = [];
      const fetchImpl = scriptedFetch(
        [
          {
            status: 200,
            body: { access_token: "acc-1", refresh_token: "ref-1", expires_in: 3600 },
          },
          { status: 200, body: [{ id: "cloud-1", url: SITE, name: "Acme" }] },
        ],
        seen,
      );
      setup(h.pi, { fetchImpl, now: () => 0, waitForCallback: okWaiter });
      expect(h.tools.has("atlassian")).toBe(false);
      await h.runCommand("atlassian", "login");

      const authNote = h.notifications.find((n) =>
        n.message.includes("auth.atlassian.com/authorize"),
      );
      expect(authNote).toBeDefined();
      expect(authNote?.message).toContain("code_challenge=");
      expect(authNote?.message).toContain("code_challenge_method=S256");
      expect(authNote?.message).toContain("audience=api.atlassian.com");
      expect(authNote?.message).toContain("client_id=test-client");
      expect(authNote?.message).not.toContain("jardopi");

      expect(seen[0]?.url).toBe(ATLASSIAN_TOKEN_URL);
      expect(seen[0]?.body).toContain("grant_type=authorization_code");
      expect(seen[0]?.body).toContain("code_verifier=");
      expect(seen[0]?.body).toContain("code=auth-1");
      expect(seen[0]?.body).not.toContain("client_secret");
      expect(seen[1]?.url).toContain("/oauth/token/accessible-resources");

      const auth = readAuth();
      expect(auth?.access).toBe("acc-1");
      expect(auth?.refresh).toBe("ref-1");
      expect(auth?.cloudId).toBe("cloud-1");
      expect(auth?.siteUrl).toBe(SITE);
      expect(h.tools.has("atlassian")).toBe(true);
    });

    it("includes client_secret only when configured, and lets the user pick a site", async () => {
      const h = createHarness();
      seedConfig({ clientSecret: "shh" });
      const seen: Recorded[] = [];
      const fetchImpl = scriptedFetch(
        [
          { status: 200, body: { access_token: "acc-1", expires_in: 3600 } },
          {
            status: 200,
            body: [
              { id: "cloud-a", url: "https://a.atlassian.net", name: "Alpha" },
              { id: "cloud-b", url: "https://b.atlassian.net", name: "Beta" },
            ],
          },
        ],
        seen,
      );
      setup(h.pi, { fetchImpl, now: () => 0, waitForCallback: okWaiter });
      h.queueSelect("Beta");
      await h.runCommand("atlassian", "login");
      expect(seen[0]?.body).toContain("client_secret=shh");
      expect(readAuth()?.cloudId).toBe("cloud-b");
    });

    it("aborts on OAuth state mismatch without exchanging the code", async () => {
      const h = createHarness();
      seedConfig();
      const seen: Recorded[] = [];
      setup(h.pi, {
        fetchImpl: scriptedFetch([], seen),
        now: () => 0,
        waitForCallback: badWaiter,
      });
      await h.runCommand("atlassian", "login");
      expect(seen.length).toBe(0);
      const errorNote = h.notifications.find((n) => n.level === "error");
      expect(errorNote?.message).toContain("state mismatch");
      expect(readAuth()).toBeUndefined();
    });

    it("explains how to register an OAuth app when config is missing", async () => {
      const h = createHarness();
      setup(h.pi, { fetchImpl: scriptedFetch([], []), now: () => 0, waitForCallback: okWaiter });
      await h.runCommand("atlassian", "login");
      const note = h.notifications.find((n) => n.level === "error");
      expect(note?.message).toContain("developer.atlassian.com");
      expect(note?.message).toContain(configPath());
      expect(h.tools.has("atlassian")).toBe(false);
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

  describe("Jira ops", () => {
    it("jira_search hits /search/jql and renders compact lines", async () => {
      const { h, seen } = authedSetup([
        {
          status: 200,
          body: {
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
              {
                key: "X-2",
                fields: { summary: "Write docs", status: { name: "To Do" } },
              },
            ],
          },
        },
      ]);
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "project = X" });
      expect(result.isError).toBeFalsy();
      expect(seen[0]?.url).toContain("/ex/jira/cloud-1/rest/api/3/search/jql?");
      expect(seen[0]?.url).toContain("jql=project+%3D+X");
      expect(seen[0]?.headers["Authorization"]).toBe("Bearer acc-1");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("2 issue(s)");
      expect(text).toContain("X-1  [In Progress] Bug  Fix login bug  @Jarod");
      expect(text).toContain("X-2  [To Do]  Write docs");
      expect(text).not.toContain("{");
    });

    it("jira_search surfaces compact API errors", async () => {
      const { h } = authedSetup([{ status: 400, body: { errorMessages: ["bad jql"] } }]);
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "nope" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("bad jql");
    });

    it("get_issue flattens the ADF description", async () => {
      const { h, seen } = authedSetup([
        {
          status: 200,
          body: {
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
          },
        },
      ]);
      const result = await h.callTool("atlassian", { op: "get_issue", key: "X-1" });
      expect(seen[0]?.url).toContain("/rest/api/3/issue/X-1?fields=");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("X-1  Bug  [In Progress]  prio: High");
      expect(text).toContain("labels: auth, urgent");
      expect(text).toContain("line one\nline two");
      expect(text).not.toContain('"type"');
    });

    it("create_issue posts fields and returns the browse link", async () => {
      const { h, seen } = authedSetup([{ status: 201, body: { key: "X-9" } }]);
      const result = await h.callTool("atlassian", {
        op: "create_issue",
        project: "X",
        summary: "New thing",
        description: "does stuff",
      });
      const payload = jsonBody(seen[0]);
      expect(dig(payload, "fields", "project", "key")).toBe("X");
      expect(dig(payload, "fields", "issuetype", "name")).toBe("Task");
      expect(dig(payload, "fields", "description", "type")).toBe("doc");
      expect(result.content[0]?.text).toBe(`created X-9  ${SITE}/browse/X-9`);
    });

    it("update_issue requires something to update", async () => {
      const { h, seen } = authedSetup([]);
      const result = await h.callTool("atlassian", { op: "update_issue", key: "X-1" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("nothing to update");
      expect(seen.length).toBe(0);
    });

    it("update_issue puts merged fields", async () => {
      const { h, seen } = authedSetup([{ status: 204 }]);
      const result = await h.callTool("atlassian", {
        op: "update_issue",
        key: "X-1",
        summary: "Renamed",
        fields: { labels: ["a"] },
      });
      expect(seen[0]?.method).toBe("PUT");
      const payload = jsonBody(seen[0]);
      expect(dig(payload, "fields", "summary")).toBe("Renamed");
      expect(dig(payload, "fields", "labels")).toEqual(["a"]);
      expect(result.content[0]?.text).toBe("updated X-1");
    });

    it("transition resolves a name to an id and posts it", async () => {
      const { h, seen } = authedSetup([
        {
          status: 200,
          body: { transitions: [{ id: "31", name: "Done", to: { name: "Done" } }] },
        },
        { status: 204 },
      ]);
      const result = await h.callTool("atlassian", {
        op: "transition",
        key: "X-1",
        transition: "done",
      });
      expect(dig(jsonBody(seen[1]), "transition", "id")).toBe("31");
      expect(result.content[0]?.text).toBe("X-1 transitioned to Done");
    });

    it("transition lists available names when no match", async () => {
      const { h } = authedSetup([
        { status: 200, body: { transitions: [{ id: "1", name: "To Do" }] } },
      ]);
      const result = await h.callTool("atlassian", {
        op: "transition",
        key: "X-1",
        transition: "Shipped",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("available: To Do");
    });

    it("comment wraps text in ADF", async () => {
      const { h, seen } = authedSetup([{ status: 201, body: { id: "5" } }]);
      const result = await h.callTool("atlassian", {
        op: "comment",
        key: "X-1",
        body: "first\n\nsecond",
      });
      const payload = jsonBody(seen[0]);
      expect(dig(payload, "body", "type")).toBe("doc");
      expect(dig(payload, "body", "content", "1", "content", "0", "text")).toBe("second");
      expect(result.content[0]?.text).toBe("commented on X-1");
    });
  });

  describe("Confluence ops", () => {
    it("confluence_search hits CQL search and renders compact lines", async () => {
      const { h, seen } = authedSetup([
        {
          status: 200,
          body: {
            results: [
              {
                id: "123",
                title: "Runbook",
                space: { key: "ENG" },
                version: { when: "2026-07-01T00:00:00Z" },
              },
            ],
          },
        },
      ]);
      const result = await h.callTool("atlassian", {
        op: "confluence_search",
        cql: 'text ~ "runbook"',
        limit: 5,
      });
      expect(seen[0]?.url).toContain("/ex/confluence/cloud-1/wiki/rest/api/content/search?");
      expect(seen[0]?.url).toContain("limit=5");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("1 page(s)");
      expect(text).toContain("123  Runbook  (ENG)  2026-07-01");
    });

    it("get_page strips storage-format markup", async () => {
      const { h, seen } = authedSetup([
        {
          status: 200,
          body: {
            id: "123",
            title: "Runbook",
            space: { key: "ENG" },
            version: { number: 4, when: "2026-07-01T00:00:00Z" },
            body: { storage: { value: "<p>Hello <b>world</b></p><p>Second &amp; more</p>" } },
          },
        },
      ]);
      const result = await h.callTool("atlassian", { op: "get_page", id: "123" });
      expect(seen[0]?.url).toContain("/wiki/rest/api/content/123?expand=body.storage");
      const text = result.content[0]?.text ?? "";
      expect(text).toContain("123  Runbook  (ENG)  v4");
      expect(text).toContain("Hello world\nSecond & more");
      expect(text).not.toContain("<p>");
    });

    it("create_page posts storage body and ancestors", async () => {
      const { h, seen } = authedSetup([
        { status: 200, body: { id: "77", _links: { webui: "/spaces/ENG/pages/77" } } },
      ]);
      const result = await h.callTool("atlassian", {
        op: "create_page",
        space: "ENG",
        title: "New page",
        body: "<p>hi</p>",
        parent: "70",
      });
      const payload = jsonBody(seen[0]);
      expect(dig(payload, "space", "key")).toBe("ENG");
      expect(dig(payload, "ancestors", "0", "id")).toBe("70");
      expect(dig(payload, "body", "storage", "representation")).toBe("storage");
      expect(result.content[0]?.text).toBe(
        `created page 77 "New page"  ${SITE}/wiki/spaces/ENG/pages/77`,
      );
    });

    it("update_page bumps the current version", async () => {
      const { h, seen } = authedSetup([
        { status: 200, body: { id: "77", title: "Old", type: "page", version: { number: 3 } } },
        { status: 200, body: { id: "77" } },
      ]);
      const result = await h.callTool("atlassian", {
        op: "update_page",
        id: "77",
        body: "<p>new</p>",
      });
      expect(seen[1]?.method).toBe("PUT");
      const payload = jsonBody(seen[1]);
      expect(dig(payload, "version", "number")).toBe(4);
      expect(dig(payload, "title")).toBe("Old");
      expect(result.content[0]?.text).toBe("updated page 77 to v4");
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
          { status: 200, body: { issues: [] } },
        ],
        { auth: { ...baseAuth(), expires: 1_000 }, deps: { now: () => 500_000 } },
      );
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(seen[0]?.url).toBe(ATLASSIAN_TOKEN_URL);
      expect(seen[0]?.body).toContain("grant_type=refresh_token");
      expect(seen[0]?.body).toContain("refresh_token=ref-1");
      expect(seen[1]?.headers["Authorization"]).toBe("Bearer acc-2");
      expect(readAuth()?.access).toBe("acc-2");
      expect(readAuth()?.refresh).toBe("ref-2");
    });

    it("retries once with a fresh token after a 401", async () => {
      const { h, seen } = authedSetup([
        { status: 401, body: {} },
        { status: 200, body: { access_token: "acc-3", expires_in: 3600 } },
        { status: 200, body: { issues: [] } },
      ]);
      const result = await h.callTool("atlassian", { op: "jira_search", jql: "x" });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]?.text).toBe("no issues match");
      expect(seen.length).toBe(3);
      expect(seen[2]?.headers["Authorization"]).toBe("Bearer acc-3");
      // rotating refresh: old refresh token is kept when none is returned
      expect(readAuth()?.refresh).toBe("ref-1");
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
});
