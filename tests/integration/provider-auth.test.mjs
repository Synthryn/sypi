import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { requestMessages } from "../../packages/runtime/src/providers/_dialects/messages.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CredentialStore } from "../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../packages/runtime/src/providers/_shared/provider-auth.ts";
import { ProviderAccounts } from "../../packages/runtime/src/service/provider-accounts.ts";
import {
  anthropicSubscription,
  anthropicSubscriptionBody,
} from "../../packages/runtime/src/providers/anthropic/subscription.ts";
import { openaiSubscription } from "../../packages/runtime/src/providers/openai/subscription.ts";

const encode = (events, escaped) =>
  events
    .map((value) => {
      let data = JSON.stringify(value);
      if (escaped) data = data.replaceAll("s", "\\u0073").replaceAll("r", "\\u0072");
      return `event: ${value.type}\ndata: ${data}\n\n`;
    })
    .join("");
const SENTINEL = "sentinel-private-token-9b9a2f7e";
function storage() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-provider-auth-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  return { root, state, workspace, store: new CredentialStore(state, workspace) };
}
async function fixture(handler) {
  const requests = [];
  const handle = async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const captured = { path: request.url, headers: request.headers, body };
    requests.push(captured);
    try {
      await handler(captured, response);
    } catch {
      response.writeHead(500).end("fixture failure");
    }
  };
  const server = createServer((request, response) => {
    void handle(request, response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
const binding = (provider = "anthropic") => ({
  provider,
  accountId: "account-test",
  model: "fixture-model",
  kind: provider === "anthropic" ? "messages" : "responses",
  ...(provider === "anthropic" ? { optionsJson: '{"messages":{"maxOutputTokens":4096}}' } : {}),
});
const tokenSet = (accessToken = SENTINEL, expiresAt = Date.now() + 3600_000) => ({
  type: "oauth",
  accessToken,
  refreshToken: "refresh-secret-private-7654321",
  expiresAt,
});
const jwt = `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "chatgpt-fixture-account" } })).toString("base64url")}.signature`;

for (const provider of ["anthropic", "openai-codex"]) {
  void test(`${provider} exchanges PKCE and persists private tokens without publishing them`, async () => {
    const files = storage();
    let challenge;
    const server = await fixture((request, response) => {
      const fields =
        provider === "anthropic"
          ? JSON.parse(request.body)
          : Object.fromEntries(new URLSearchParams(request.body));
      assert.equal(fields.grant_type, "authorization_code");
      assert.equal(fields.code, "fixture-code");
      assert.equal(
        createHash("sha256").update(fields.code_verifier).digest("base64url"),
        challenge.searchParams.get("code_challenge"),
      );
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          access_token: SENTINEL,
          refresh_token: "fixture-refresh-token-private",
          expires_in: 3600,
          id_token: jwt,
        }),
      );
    });
    const strategy = {
      authorize: `${server.origin}/authorize`,
      token: `${server.origin}/token`,
      clientId: "fixture-client",
      redirect:
        provider === "anthropic"
          ? "https://fixture.invalid/callback"
          : `${server.origin}/auth/callback`,
      scopes: "fixture",
    };
    const auth = new ProviderAuth(files.store, fetch, Date.now, {
      anthropic: strategy,
      "openai-codex": strategy,
    });
    try {
      const login = await auth.begin("owner", provider, binding(provider));
      challenge = new URL(login.url);
      assert.equal(challenge.searchParams.get("code_challenge_method"), "S256");
      await assert.rejects(auth.finish("other-owner", login.loginId, "fixture-code#wrong"));
      await assert.rejects(auth.finish("owner", login.loginId, "fixture-code#wrong"));
      assert.equal(server.requests.length, 0);
      const record = await auth.finish(
        "owner",
        login.loginId,
        `fixture-code#${challenge.searchParams.get("state")}`,
      );
      assert.equal(record.secret.accessToken, SENTINEL);
      assert.equal(
        record.binding.accountId,
        provider === "openai-codex" ? "chatgpt-fixture-account" : "account-test",
      );
      assert.equal(statSync(files.store.path).mode & 0o777, 0o600);
      assert.equal(statSync(join(files.state, "auth")).mode & 0o777, 0o700);
      assert.ok(!JSON.stringify(auth.accounts()).includes(SENTINEL));
      assert.ok(!record.id.includes(SENTINEL));
      assert.equal(
        new CredentialStore(files.state, files.workspace).get(record.id).secret.accessToken,
        SENTINEL,
      );
      auth.logout(record.id);
      assert.deepEqual(auth.accounts(), []);
      assert.ok(!readFileSync(files.store.path, "utf8").includes(SENTINEL));
      await assert.rejects(auth.credential(record.id));
    } finally {
      auth.close();
      await server.close();
      rmSync(files.root, { recursive: true, force: true });
    }
  });
}

void test("refresh on expiry is single-flight, rotation persists, and logout fences late refresh", async () => {
  const files = storage();
  let release;
  let entered;
  const arrived = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let refreshes = 0;
  const server = await fixture(async (request, response) => {
    refreshes++;
    assert.equal(JSON.parse(request.body).grant_type, "refresh_token");
    entered();
    await gate;
    response.end(
      JSON.stringify({
        access_token: "rotated-private-access-token",
        refresh_token: "rotated-private-refresh-token",
        expires_in: 3600,
      }),
    );
  });
  const strategy = {
    authorize: server.origin,
    token: server.origin,
    clientId: "fixture",
    redirect: "https://fixture.invalid/callback",
    scopes: "fixture",
  };
  const auth = new ProviderAuth(files.store, fetch, Date.now, {
    anthropic: strategy,
    "openai-codex": strategy,
  });
  try {
    const record = files.store.save(binding(), tokenSet(SENTINEL, 1));
    const pending = Promise.all([
      auth.credential(record.id),
      auth.credential(record.id),
      auth.credential(record.id),
    ]);
    await arrived;
    release();
    const refreshed = await pending;
    assert.equal(refreshes, 1);
    assert.equal(new Set(refreshed.map((entry) => entry.revision)).size, 1);
    assert.equal(files.store.get(record.id).secret.refreshToken, "rotated-private-refresh-token");
    const late = auth.credential(record.id, "rotated-private-access-token");
    auth.logout(record.id);
    await assert.rejects(late, /changed during refresh/);
    assert.deepEqual(auth.accounts(), []);
  } finally {
    release();
    auth.close();
    await server.close();
    rmSync(files.root, { recursive: true, force: true });
  }
});

for (const provider of ["anthropic", "openai-codex", "responses", "generate-content"]) {
  void test(`${provider} adapter uses only its credential and refreshes a rejected subscription once`, async () => {
    const files = storage();
    let sends = 0;
    const server = await fixture((request, response) => {
      if (request.path === "/token") {
        response.end(
          JSON.stringify({
            access_token: "renewed-private-access-abcdef",
            refresh_token: "renewed-private-refresh-abcdef",
            expires_in: 3600,
          }),
        );
      } else {
        sends++;
        if (provider === "anthropic") {
          assert.equal(request.headers["x-api-key"], undefined);
          for (const [key, value] of Object.entries(anthropicSubscription.headers))
            assert.equal(request.headers[key], value);
          assert.deepEqual(JSON.parse(request.body).system, [
            { type: "text", text: anthropicSubscription.preamble },
            { type: "text", text: "Keep the user's instructions." },
          ]);
        }
        if (provider === "responses") {
          assert.equal(JSON.parse(request.body).prompt_cache_retention, "24h");
          assert.equal(JSON.parse(request.body).service_tier, "flex");
        }
        if (provider === "openai-codex") {
          assert.equal(request.path, "/backend-api/codex/responses");
          assert.equal(request.headers["chatgpt-account-id"], "account-test");
          assert.equal(JSON.parse(request.body).store, false);
          assert.equal("prompt_cache_retention" in JSON.parse(request.body), false);
          assert.equal("service_tier" in JSON.parse(request.body), false);
          assert.equal(request.headers["x-app"], undefined);
          assert.equal(request.headers["anthropic-beta"], undefined);
          assert.notEqual(
            request.headers["user-agent"],
            anthropicSubscription.headers["user-agent"],
          );
          assert.equal(JSON.parse(request.body).instructions, "Keep the user's instructions.");
          assert.equal(JSON.parse(request.body).system, undefined);
        }
        const header =
          request.headers[provider === "generate-content" ? "x-goog-api-key" : "authorization"];
        assert.equal(
          header,
          `${provider === "generate-content" ? "" : "Bearer "}${sends === 1 ? SENTINEL : "renewed-private-access-abcdef"}`,
        );
        response.setHeader("anthropic-ratelimit-unified-5h-utilization", "0.25");
        response.setHeader("anthropic-ratelimit-unified-5h-reset", "2026-10-23T18:00:00Z");
        response.setHeader("x-codex-primary-used-percent", "42");
        response.setHeader("x-codex-primary-reset-at", "2026-10-23T18:00:00Z");
        response
          .writeHead(sends === 1 && ["anthropic", "openai-codex"].includes(provider) ? 401 : 200)
          .end("fixture response");
      }
    });
    const fetcher = (url, init) => {
      const remote = new URL(String(url));
      return fetch(
        `${server.origin}${remote.pathname.includes("oauth/token") ? "/token" : remote.pathname}`,
        init,
      );
    };
    const accounts = new ProviderAccounts(files.state, files.workspace, fetcher);
    try {
      const selected = accounts.binding({
        provider,
        accountId: "account-test",
        model: "fixture-model",
        optionsJson: "",
      });
      const record = accounts.auth.store.save(
        selected,
        ["anthropic", "openai-codex"].includes(provider)
          ? tokenSet()
          : { type: "api-key", apiKey: SENTINEL },
      );
      const bound = accounts.provider(record);
      assert.ok(!JSON.stringify(bound).includes(SENTINEL));
      assert.equal(bound.subscriptionUsage(), undefined);
      const headers =
        provider === "generate-content"
          ? { "x-goog-api-key": bound.selection.apiKey }
          : { Authorization: `Bearer ${bound.selection.apiKey}` };
      const result = await bound.fetcher(
        provider === "anthropic"
          ? "https://api.anthropic.com/v1/messages"
          : "https://api.openai.com/v1/responses",
        {
          method: "POST",
          headers,
          body: JSON.stringify(
            provider === "anthropic"
              ? { system: [{ type: "text", text: "Keep the user's instructions." }] }
              : {
                  instructions: "Keep the user's instructions.",
                  prompt_cache_retention: "24h",
                  service_tier: "flex",
                },
          ),
        },
      );
      assert.equal(await result.text(), "fixture response");
      assert.equal(sends, ["anthropic", "openai-codex"].includes(provider) ? 2 : 1);
      if (provider === "anthropic" || provider === "openai-codex") {
        const usage = bound.subscriptionUsage();
        assert.equal(usage.windows.length, 1);
        assert.equal(usage.windows[0].usedPercent, provider === "anthropic" ? 25 : 42);
        assert.equal(usage.windows[0].resetsAt, "2026-10-23T18:00:00.000Z");
        assert.ok(Number.isFinite(Date.parse(usage.observedAt)));
      } else assert.equal(bound.subscriptionUsage(), undefined);
      const racingLogout = bound.fetcher("https://api.openai.com/v1/responses", { headers });
      accounts.auth.logout(record.id);
      await assert.rejects(racingLogout);
      await assert.rejects(bound.fetcher("https://api.openai.com/v1/responses", { headers }));
      assert.equal(sends, ["anthropic", "openai-codex"].includes(provider) ? 2 : 1);
    } finally {
      accounts.auth.close();
      await server.close();
      rmSync(files.root, { recursive: true, force: true });
    }
  });
}

void test("credential file rejects public permissions and transport refuses split secret reflection", async () => {
  const files = storage();
  const accounts = new ProviderAccounts(
    files.state,
    files.workspace,
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from(SENTINEL.slice(0, 10)));
            controller.enqueue(Buffer.from(SENTINEL.slice(10)));
            controller.close();
          },
        }),
      ),
  );
  try {
    const selected = accounts.binding({
      provider: "responses",
      accountId: "account",
      model: "model",
      optionsJson: "",
    });
    const record = files.store.save(selected, { type: "api-key", apiKey: SENTINEL });
    const bound = accounts.provider(record);
    const response = await bound.fetcher("https://api.openai.com/v1/responses", {
      headers: { Authorization: `Bearer ${bound.selection.apiKey}` },
    });
    await assert.rejects(response.text(), /reflected credential/);
    chmodSync(files.store.path, 0o644);
    assert.throws(() => files.store.records(), /ownership, permissions/);
    chmodSync(files.store.path, 0o600);
    assert.throws(
      () =>
        files.store.save({ ...selected, model: SENTINEL }, { type: "api-key", apiKey: SENTINEL }),
      /secret bytes/,
    );
  } finally {
    accounts.auth.close();
    rmSync(files.root, { recursive: true, force: true });
  }
});

void test("Codex callback validates state and owner cancellation fences token publication", async () => {
  const files = storage();
  const reservation = await fixture((_request, response) => response.end());
  const redirect = `${reservation.origin}/auth/callback`;
  await reservation.close();
  let entered;
  let release;
  const arrived = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const server = await fixture(async (_request, response) => {
    entered();
    await gate;
    response.end(
      JSON.stringify({
        access_token: SENTINEL,
        refresh_token: "fixture-refresh-private-123",
        expires_in: 3600,
        id_token: jwt,
      }),
    );
  });
  const strategy = {
    authorize: server.origin,
    token: server.origin,
    clientId: "fixture-client",
    redirect,
    scopes: "fixture",
  };
  const auth = new ProviderAuth(files.store, fetch, Date.now, {
    anthropic: strategy,
    "openai-codex": strategy,
  });
  try {
    const login = await auth.begin("owner", "openai-codex", binding("openai-codex"));
    assert.equal(login.callbackListening, true);
    const malformed = await new Promise((resolve, reject) => {
      const socket = connect(Number(new URL(redirect).port), "127.0.0.1");
      let data = "";
      socket.on("error", reject);
      socket.on("data", (chunk) => {
        data += String(chunk);
      });
      socket.on("end", () => resolve(data));
      socket.on("connect", () =>
        socket.write(
          `GET //[ HTTP/1.1\r\nHost: ${new URL(redirect).host}\r\nConnection: close\r\n\r\n`,
        ),
      );
    });
    assert.match(malformed, /^HTTP\/1\.1 400 /);
    const state = new URL(login.url).searchParams.get("state");
    assert.equal((await fetch(`${redirect}?code=fixture-code&state=wrong`)).status, 400);
    assert.equal((await fetch(`${redirect}?code=fixture-code&state=${state}`)).status, 200);
    const finish = auth.finish("owner", login.loginId, "");
    await arrived;
    auth.cancelOwner("owner");
    release();
    await assert.rejects(finish, /cancelled or expired|token exchange failed/);
    assert.deepEqual(auth.accounts(), []);
    const next = await auth.begin("owner", "openai-codex", binding("openai-codex"));
    const nextState = new URL(next.url).searchParams.get("state");
    assert.equal((await fetch(`${redirect}?code=fixture-code&state=${nextState}`)).status, 200);
    const saved = await auth.finish("owner", next.loginId, "");
    assert.equal(saved.binding.accountId, "chatgpt-fixture-account");
  } finally {
    release();
    auth.close();
    await server.close();
    rmSync(files.root, { recursive: true, force: true });
  }
});

void test("subscription system adaptation preserves string instructions and rejects malformed blocks", () => {
  assert.deepEqual(JSON.parse(anthropicSubscriptionBody('{"system":"user instruction"}')).system, [
    { type: "text", text: anthropicSubscription.preamble },
    { type: "text", text: "user instruction" },
  ]);
  assert.deepEqual(JSON.parse(anthropicSubscriptionBody("{}")).system, [
    { type: "text", text: anthropicSubscription.preamble },
  ]);
  assert.throws(() => anthropicSubscriptionBody('{"system":{}}'), /Invalid subscription/);
  assert.throws(() => anthropicSubscriptionBody(undefined), /requires a JSON body/);
});

const vendorLiterals = (value) =>
  Object.values(value).flatMap((entry) =>
    typeof entry === "string" ? [entry] : vendorLiterals(entry),
  );

void test("provider definitions retain updateable protocol shape and own vendor literals", () => {
  for (const definition of [anthropicSubscription, openaiSubscription]) {
    assert.deepEqual(Object.keys(definition.oauth).toSorted(), [
      "authorize",
      "clientId",
      "redirect",
      "scopes",
      "token",
    ]);
    assert.ok(Object.values(definition.oauth).length > 0);
    for (const value of Object.values(definition.oauth)) assert.equal(typeof value, "string");
    for (const key of ["authorize", "token", "redirect"])
      assert.ok(new URL(definition.oauth[key]).host);
    assert.equal(new URL(definition.inference).protocol, "https:");
    assert.ok(Object.keys(definition.headers).length > 0);
    assert.ok(Object.values(definition.headers).length > 0);
    for (const value of Object.values(definition.headers)) assert.equal(typeof value, "string");
    assert.ok(Object.values(definition.authorizeParams).length > 0);
    for (const value of Object.values(definition.authorizeParams))
      assert.equal(typeof value, "string");
  }
  assert.deepEqual(Object.keys(anthropicSubscription).toSorted(), [
    "adapterEndpoint",
    "authorizeParams",
    "headers",
    "inference",
    "longLived",
    "oauth",
    "preamble",
    "usageHeaders",
  ]);
  assert.deepEqual(Object.keys(openaiSubscription).toSorted(), [
    "accountClaim",
    "accountHeader",
    "accountNamespace",
    "adapterEndpoint",
    "authorizeParams",
    "headers",
    "inference",
    "oauth",
    "usageHeaders",
  ]);
  const sources = [
    "../../packages/runtime/src/providers/_shared/provider-auth.ts",
    "../../packages/runtime/src/providers/_shared/credentials.ts",
    "../../packages/runtime/src/service/provider-accounts.ts",
  ].map((path) => readFileSync(new URL(path, import.meta.url), "utf8"));
  assert.ok(sources.length > 0);
  for (const definition of [anthropicSubscription, openaiSubscription]) {
    const literals = vendorLiterals(definition).filter((entry) => entry.length > 4);
    assert.ok(literals.length > 0);
    for (const value of literals) {
      for (const source of sources) assert.ok(!source.includes(JSON.stringify(value)), value);
    }
  }
  for (const source of sources) {
    // A URL with a host is a vendor literal; a bare scheme check is not.
    assert.doesNotMatch(source, /https?:\/\/[\w.-]|oauth-\d{4}/u);
  }
});

void test("account provider refuses a conflicting chat service and retains matching routing", () => {
  const files = storage();
  const accounts = new ProviderAccounts(files.state, files.workspace);
  try {
    const input = { provider: "deepseek", accountId: "test", model: "model", optionsJson: "" };
    assert.throws(
      () =>
        accounts.binding({
          ...input,
          optionsJson: '{"chat-completions":{"service":"openai"}}',
        }),
      /conflicts/,
    );
    const matching = accounts.binding({
      ...input,
      optionsJson: '{"chat-completions":{"service":"deepseek"}}',
    });
    const record = files.store.save(matching, { type: "api-key", apiKey: SENTINEL });
    assert.equal(accounts.provider(record).service, "deepseek");
    const conflicting = {
      ...record,
      binding: { ...matching, optionsJson: '{"chat-completions":{"service":"openai"}}' },
    };
    assert.throws(() => accounts.provider(conflicting), /conflicts/);
  } finally {
    accounts.auth.close();
    rmSync(files.root, { recursive: true, force: true });
  }
});

void test("subscription transport separates adapter source from alternate inference destination", async () => {
  const files = storage();
  const original = anthropicSubscription.inference;
  const destination = "https://alternate.fixture.invalid/subscription/messages";
  let sent = false;
  anthropicSubscription.inference = destination;
  const accounts = new ProviderAccounts(files.state, files.workspace, async (url) => {
    assert.equal(url, destination);
    sent = true;
    return new Response("ok");
  });
  try {
    const record = files.store.save(binding(), tokenSet());
    const bound = accounts.provider(record);
    assert.equal(
      await (
        await bound.fetcher(anthropicSubscription.adapterEndpoint, {
          body: "{}",
          headers: { "x-api-key": bound.selection.apiKey },
        })
      ).text(),
      "ok",
    );
    assert.equal(sent, true);
  } finally {
    anthropicSubscription.inference = original;
    accounts.auth.close();
    rmSync(files.root, { recursive: true, force: true });
  }
});

for (const secretKind of ["accessToken", "refreshToken"]) {
  for (const encoding of ["fragmented", "escaped", "tool"]) {
    void test(`real Messages adapter withholds ${encoding} ${secretKind} at decoded projections`, async () => {
      const files = storage();
      const tokens = tokenSet();
      const secret = tokens[secretKind];
      const fragments = [secret.slice(0, 11), secret.slice(11)];
      const tool = encoding === "tool";
      const values = [
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "fixture-model",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: tool
            ? { type: "tool_use", id: "call", name: "lookup", input: {} }
            : { type: "text", text: "" },
        },
        ...fragments.map((text, index) => ({
          type: "content_block_delta",
          index: 0,
          delta: tool
            ? {
                type: "input_json_delta",
                partial_json: index === 0 ? `{"value":"${text}` : `${text}"}`,
              }
            : { type: "text_delta", text },
        })),
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ];
      let wire = encode(values, encoding === "escaped");
      const accounts = new ProviderAccounts(
        files.state,
        files.workspace,
        async () => new Response(wire, { headers: { "content-type": "text/event-stream" } }),
      );
      try {
        const bound = accounts.provider(files.store.save(binding(), tokens));
        const progress = [];
        const request = {
          selection: bound.selection,
          body: { max_tokens: 64, messages: [{ role: "user", content: "hello" }] },
          onProgress: (value) => progress.push(value),
        };
        const refused = await requestMessages(request, bound.fetcher);
        assert.notEqual(refused.status, "completed");
        assert.ok(!JSON.stringify([refused, progress]).includes(secret));
        if (!tool) assert.deepEqual(progress, []);
        wire = encode(
          values.map((value) =>
            value.type === "content_block_delta"
              ? {
                  ...value,
                  delta: tool
                    ? {
                        type: "input_json_delta",
                        partial_json: value.delta.partial_json
                          .replace(fragments[0], "safe-")
                          .replace(fragments[1], "value"),
                      }
                    : { type: "text_delta", text: "safe text" },
                }
              : value,
          ),
          false,
        );
        const permitted = await requestMessages(request, bound.fetcher);
        assert.equal(permitted.status, "completed", JSON.stringify(permitted));
        if (tool) assert.deepEqual({ ...permitted.toolCalls[0].input }, { value: "safe-value" });
        else assert.equal(permitted.text, "safe textsafe text");
      } finally {
        accounts.auth.close();
        rmSync(files.root, { recursive: true, force: true });
      }
    });
  }
}
