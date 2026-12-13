import { afterEach, expect, test, vi } from "vitest";
import {
  ANTHROPIC_PREWARM_URL,
  PREWARM_INTERVAL_MS,
  prewarmConnection,
  resetPrewarmForTesting,
} from "../../../../packages/runtime/src/providers/connection-prewarm.ts";
import { prewarmSession } from "../../../../packages/runtime/src/service/application/prewarm.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

afterEach(() => {
  resetPrewarmForTesting();
  vi.unstubAllGlobals();
});

/** The runtime's account fetcher adds credentials; the probe must never go through it. */
function account(kind: "messages" | "responses", providerId = "anthropic") {
  const credentialed = vi.fn<() => Promise<Response>>(
    async () => new Response(null, { status: 200 }),
  );
  const provider = {
    kind,
    providerId,
    credentialReference: "c",
    modelReference: "m",
    fetcher: credentialed,
  } as unknown as PrivateRuntimeProvider;
  return { provider, credentialed };
}

function probe() {
  const calls: { url: string; init: RequestInit }[] = [];
  const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 401 });
  }) as unknown as typeof fetch;
  return { calls, send };
}

test("the probe is a bare HEAD to the fixed Anthropic path: no headers, no credentials, not the account's fetcher", async () => {
  const { provider, credentialed } = account("messages");
  const { calls, send } = probe();
  await prewarmConnection(provider, send, () => 0);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe(ANTHROPIC_PREWARM_URL);
  expect(calls[0]?.init.method).toBe("HEAD");
  expect(calls[0]?.init.headers).toEqual({});
  expect(calls[0]?.init.credentials).toBe("omit");
  expect(credentialed).not.toHaveBeenCalled();
});

test("a provider that is not Anthropic Messages is never probed", async () => {
  const { calls, send } = probe();
  await prewarmConnection(account("responses").provider, send, () => 0);
  expect(calls).toEqual([]);
});

test.each(["cloudflare-ai-gateway", "gitlab-duo", "custom-messages"])(
  "a Messages provider routed through %s is never probed at api.anthropic.com",
  async (providerId) => {
    const { calls, send } = probe();
    await prewarmConnection(account("messages", providerId).provider, send, () => 0);
    expect(calls).toEqual([]);
  },
);

test("a host is warmed at most once per 30 seconds", async () => {
  const { provider } = account("messages");
  const { calls, send } = probe();
  let now = 1000;
  await prewarmConnection(provider, send, () => now);
  now += PREWARM_INTERVAL_MS - 1;
  await prewarmConnection(provider, send, () => now);
  expect(calls).toHaveLength(1);
  now += 1;
  await prewarmConnection(provider, send, () => now);
  expect(calls).toHaveLength(2);
});

test("a network failure is swallowed", async () => {
  const send = vi.fn<() => Promise<Response>>(async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  await expect(prewarmConnection(account("messages").provider, send)).resolves.toBeUndefined();
});

function session(model?: { credentialReference: string; modelReference: string }) {
  const provider = account("messages").provider;
  const ctx = {
    requestTuning: undefined as { connectionPrewarm?: true } | undefined,
    providers: [provider],
    providerForRole: () => provider,
    profileCatalog: { resolveSaved: () => ({}) },
  };
  return {
    ctx,
    session: { state: { model }, profile: { id: "p" }, identity: { sessionId: "s1" } },
  };
}

test("a session warms its connection only while the setting is on, for its own or the profile's model", async () => {
  const fetched = vi.fn<() => Promise<Response>>(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetched);
  const { ctx, session: held } = session();
  prewarmSession(ctx as never, held as never);
  expect(fetched).not.toHaveBeenCalled();

  // Tuning the client sent with models.connectionPrewarm = false: the key is absent, so no request.
  ctx.requestTuning = {};
  prewarmSession(ctx as never, held as never);
  expect(fetched).not.toHaveBeenCalled();

  ctx.requestTuning = { connectionPrewarm: true };
  prewarmSession(ctx as never, held as never);
  expect(fetched).toHaveBeenCalledTimes(1);

  resetPrewarmForTesting();
  const own = session({ credentialReference: "c", modelReference: "m" });
  own.ctx.requestTuning = { connectionPrewarm: true };
  own.ctx.providerForRole = () => {
    throw new Error("the session's own model wins over the profile's");
  };
  prewarmSession(own.ctx as never, own.session as never);
  expect(fetched).toHaveBeenCalledTimes(2);
});

test("prewarm asks for the profile's model under the session's own key without remembering it", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 401 })),
  );
  resetPrewarmForTesting();
  const { ctx, session: held } = session();
  ctx.requestTuning = { connectionPrewarm: true };
  const asked = vi.fn<(...args: unknown[]) => unknown>(() => ctx.providers[0]);
  ctx.providerForRole = asked as never;
  prewarmSession(ctx as never, held as never);
  expect(asked).toHaveBeenCalledWith(expect.anything(), undefined, undefined, {
    key: "s1",
    peek: true,
  });
});
