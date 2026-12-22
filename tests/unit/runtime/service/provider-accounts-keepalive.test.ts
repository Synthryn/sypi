import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, afterAll } from "vitest";
import {
  CACHE_KEEPALIVE_BETA,
  CACHE_TOUCH_ENDPOINT,
  CacheKeepalive,
  closeAllKeepalives,
  keepaliveScope,
} from "../../../../packages/runtime/src/providers/anthropic/cache-keepalive.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const MESSAGES = "https://api.anthropic.com/v1/messages";
const LONG = JSON.stringify({
  model: "m",
  messages: [
    {
      role: "user",
      content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral", ttl: "1h" } }],
    },
  ],
});
const ACTIVE = { "request-id": "req_1", "anthropic-cache-keepalive": "active" };

interface Seen {
  url: string;
  headers: Headers;
  body: string;
}

/** An Anthropic account (subscription or API key) over a fetcher the test scripts per URL. */
function setup(
  secret: "oauth" | "key",
  respond: (seen: Seen, index: number) => Response | Promise<Response>,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-keepalive-accounts-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const seen: Seen[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const entry = {
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    seen.push(entry);
    return respond(entry, seen.length - 1);
  };
  const accounts = new ProviderAccounts(join(root, "state"), join(root, "workspace"), fetcher);
  const binding = accounts.binding({
    provider: "anthropic",
    accountId: "anthropic-main",
    model: "claude-sonnet-4-5",
    optionsJson: "",
  });
  accounts.auth.store.save(
    binding,
    secret === "oauth"
      ? {
          type: "oauth",
          accessToken: "access-1",
          refreshToken: "refresh-1",
          expiresAt: Date.now() + 86_400_000,
        }
      : { type: "api-key", apiKey: "sk-ant-api-key-0123456789" },
  );
  const provider = accounts.providers().at(-1);
  if (provider?.kind !== "messages") throw new Error("expected a messages provider");
  return { accounts, seen, fetcher: provider.fetcher };
}

const touch = (fetcher: typeof fetch) =>
  fetcher(CACHE_TOUCH_ENDPOINT, { method: "POST", body: JSON.stringify({ request_id: "req_1" }) });
const message = (fetcher: typeof fetch) => fetcher(MESSAGES, { method: "POST", body: LONG });
const ok = () => Response.json({ type: "message" });

afterEach(() => closeAllKeepalives());

it("a touch the server rate limits leaves the account usable: the next real request goes out at once", async () => {
  const box = setup("oauth", (seen) =>
    seen.url === CACHE_TOUCH_ENDPOINT
      ? new Response("slow down", { status: 429, headers: { "retry-after": "3600" } })
      : ok(),
  );
  expect((await touch(box.fetcher)).status).toBe(429);
  expect(box.accounts.pause.pauses()).toEqual([]);
  const reply = await message(box.fetcher);
  expect(reply.status).toBe(200);
  expect(box.seen.map((entry) => entry.url)).toEqual([CACHE_TOUCH_ENDPOINT, MESSAGES]);
});

it("a touch that gets a 5xx or throws leaves the account usable", async () => {
  let mode: "5xx" | "throw" = "5xx";
  const box = setup("oauth", (seen) => {
    if (seen.url !== CACHE_TOUCH_ENDPOINT) return ok();
    if (mode === "throw") throw new TypeError("fetch failed");
    return new Response("down", { status: 503, headers: { "retry-after": "3600" } });
  });
  expect((await touch(box.fetcher)).status).toBe(503);
  mode = "throw";
  await expect(touch(box.fetcher)).rejects.toThrow("Provider transport failed");
  expect(box.accounts.pause.pauses()).toEqual([]);
  expect((await message(box.fetcher)).status).toBe(200);
  expect(box.seen.map((entry) => entry.url)).toEqual([
    CACHE_TOUCH_ENDPOINT,
    CACHE_TOUCH_ENDPOINT,
    MESSAGES,
  ]);
});

it("a touch refused with 401 refreshes the token and is retried once, never looped", async () => {
  const box = setup("oauth", (seen) => {
    if (seen.url.endsWith("/v1/oauth/token"))
      return Response.json({
        access_token: "access-2",
        refresh_token: "refresh-2",
        expires_in: 3600,
      });
    return new Response("no", { status: 401 });
  });
  expect((await touch(box.fetcher)).status).toBe(401);
  const touches = box.seen.filter((entry) => entry.url === CACHE_TOUCH_ENDPOINT);
  expect(touches.map((entry) => entry.headers.get("authorization"))).toEqual([
    "Bearer access-1",
    "Bearer access-2",
  ]);
});

it("a touch goes only to the cache_touch endpoint, with the beta and no preamble added to its body", async () => {
  const box = setup("oauth", () => ok());
  await touch(box.fetcher);
  expect(box.seen).toHaveLength(1);
  expect(box.seen[0]?.url).toBe(CACHE_TOUCH_ENDPOINT);
  expect(box.seen[0]?.headers.get("anthropic-beta")).toContain(CACHE_KEEPALIVE_BETA);
  expect(box.seen[0]?.body).toBe('{"request_id":"req_1"}');
});

it("only a subscription Messages request advertises the keepalive beta; an API key never does", async () => {
  const scope = new CacheKeepalive(() => true);
  const send = async (secret: "oauth" | "key") => {
    const box = setup(secret, () => new Response("{}", { headers: ACTIVE }));
    await keepaliveScope.run(scope, () => message(box.fetcher));
    return box.seen[0]?.headers.get("anthropic-beta") ?? "";
  };
  expect(await send("oauth")).toContain(CACHE_KEEPALIVE_BETA);
  expect(await send("key")).not.toContain(CACHE_KEEPALIVE_BETA);
});

it("only a successful reply arms the keepalive: an error reply that carries the header holds no record", async () => {
  const armed = async (status: number) => {
    const scope = new CacheKeepalive(() => true);
    const box = setup("oauth", () => new Response("{}", { status, headers: ACTIVE }));
    await keepaliveScope.run(scope, () => message(box.fetcher));
    return scope.held();
  };
  expect(await armed(200)).toBe(true);
  expect(await armed(400)).toBe(false);
  expect(await armed(503)).toBe(false);
});

it("a subscription request is not touched or advertised when no keepalive is in scope", async () => {
  const box = setup("oauth", () => new Response("{}", { headers: ACTIVE }));
  await message(box.fetcher);
  expect(box.seen[0]?.headers.get("anthropic-beta")).toBe(
    "oauth-2025-04-20,interleaved-thinking-2025-05-14",
  );
});
