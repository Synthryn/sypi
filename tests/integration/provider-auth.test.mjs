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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CredentialStore } from "../../packages/runtime/src/providers/credentials.ts";
import { ProviderAuth } from "../../packages/runtime/src/providers/provider-auth.ts";
import { ProviderAccounts } from "../../packages/runtime/src/service/provider-accounts.ts";
import {
  anthropicSubscription,
  anthropicSubscriptionBody,
} from "../../packages/runtime/src/providers/anthropic-subscription.ts";
import { openaiSubscription } from "../../packages/runtime/src/providers/openai-subscription.ts";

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
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const captured = { path: request.url, headers: request.headers, body };
    requests.push(captured);
    try {
      await handler(captured, response);
    } catch {
      response.writeHead(500).end("fixture failure");
    }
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
  test(`${provider} exchanges PKCE and persists private tokens without publishing them`, async () => {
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

test("refresh on expiry is single-flight, rotation persists, and logout fences late refresh", async () => {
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
  test(`${provider} adapter uses only its credential and refreshes a rejected subscription once`, async () => {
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
        if (provider === "openai-codex") {
          assert.equal(request.path, "/backend-api/codex/responses");
          assert.equal(request.headers["chatgpt-account-id"], "account-test");
          assert.equal(JSON.parse(request.body).store, false);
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
              : { instructions: "Keep the user's instructions." },
          ),
        },
      );
      assert.equal(await result.text(), "fixture response");
      assert.equal(sends, ["anthropic", "openai-codex"].includes(provider) ? 2 : 1);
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

test("credential file rejects public permissions and transport refuses split secret reflection", async () => {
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

test("Codex callback validates state and owner cancellation fences token publication", async () => {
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
    const state = new URL(login.url).searchParams.get("state");
    assert.equal((await fetch(`${redirect}?code=fixture-code&state=wrong`)).status, 400);
    assert.equal((await fetch(`${redirect}?code=fixture-code&state=${state}`)).status, 200);
    const finish = auth.finish("owner", login.loginId, "");
    await arrived;
    auth.cancelOwner("owner");
    release();
    await assert.rejects(finish, /cancelled or expired/);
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

test("subscription system adaptation preserves string instructions and rejects malformed blocks", () => {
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

test("provider definitions retain updateable protocol shape and own vendor literals", () => {
  for (const definition of [anthropicSubscription, openaiSubscription]) {
    assert.deepEqual(Object.keys(definition.oauth).toSorted(), [
      "authorize",
      "clientId",
      "redirect",
      "scopes",
      "token",
    ]);
    for (const value of Object.values(definition.oauth)) assert.equal(typeof value, "string");
    for (const key of ["authorize", "token", "redirect"])
      assert.ok(new URL(definition.oauth[key]).host);
    assert.equal(new URL(definition.inference).protocol, "https:");
    assert.ok(Object.keys(definition.headers).length > 0);
    for (const value of Object.values(definition.headers)) assert.equal(typeof value, "string");
    for (const value of Object.values(definition.authorizeParams))
      assert.equal(typeof value, "string");
  }
  assert.deepEqual(Object.keys(anthropicSubscription).toSorted(), [
    "authorizeParams",
    "headers",
    "inference",
    "oauth",
    "preamble",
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
  ]);
  const sources = [
    "../../packages/runtime/src/providers/provider-auth.ts",
    "../../packages/runtime/src/providers/credentials.ts",
    "../../packages/runtime/src/service/provider-accounts.ts",
  ].map((path) => readFileSync(new URL(path, import.meta.url), "utf8"));
  for (const definition of [anthropicSubscription, openaiSubscription]) {
    for (const value of vendorLiterals(definition).filter((entry) => entry.length > 4)) {
      for (const source of sources) assert.ok(!source.includes(JSON.stringify(value)), value);
    }
  }
  for (const source of sources) {
    assert.doesNotMatch(source, /https?:\/\/|oauth-\d{4}/);
  }
});
