import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcCallEnvelope,
} from "../../../../../../packages/protocol/src/rpc-envelope.ts";
import { ProviderAccounts } from "../../../../../../packages/runtime/src/service/provider-accounts.ts";
import type { RuntimeContext } from "../../../../../../packages/runtime/src/service/application/context.ts";
import { handleAccountResetRequest } from "../../../../../../packages/runtime/src/service/application/dispatch/account-reset-requests.ts";
import { dispatchCore } from "../../../../../../packages/runtime/src/service/application/dispatch/router.ts";

const TOKEN = "sk-ant-oat01-FIXTURE-TOKEN-do-not-leak";
const WINDOW = "window-1";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const cedar = {
  cedar_ember: {
    eligible: true,
    next_grant_id: "g1",
    grants: [
      {
        id: "g1",
        resets_left: 1,
        usable_now: true,
        label: "Weekly",
        ends_at: "2099-01-01T00:00:00Z",
        clears: ["weekly"],
      },
    ],
  },
};

function setup(provider: "anthropic" | "openai-codex", spend: (url: string) => Response) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-resets-"));
  roots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const posts: string[] = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method === "POST") {
      posts.push(typeof init.body === "string" ? init.body : "");
      return Promise.resolve(spend(url));
    }
    if (url.includes("/profile"))
      return Promise.resolve(Response.json({ organization: { uuid: "org-1" } }));
    if (url.includes("rate-limit-reset-credits"))
      return Promise.resolve(
        Response.json({ available_count: 1, credits: [{ id: "c1", status: "available" }] }),
      );
    return Promise.resolve(Response.json(cedar));
  };
  const accounts = new ProviderAccounts(state, workspace, fetcher, undefined, {});
  const record = accounts.auth.store.save(
    { provider, accountId: "acct", model: "default", kind: "subscription" },
    {
      type: "oauth",
      accessToken: TOKEN,
      refreshToken: "refresh-FIXTURE",
      expiresAt: Date.now() + 3_600_000,
    },
  );
  const ctx = { accounts, controllingUsers: new Set([WINDOW]) } as unknown as RuntimeContext;
  const direct = async (method: string, params: unknown, connectionId = WINDOW) => {
    const call = parseRpcEnvelope(frame(method, params)) as Extract<
      RpcCallEnvelope,
      { kind: "request" }
    >;
    const reply = await handleAccountResetRequest(ctx, {
      call,
      principal: "user",
      connectionId,
    } as never);
    if (!(reply instanceof Uint8Array)) throw new Error("no reply");
    return parseRpcEnvelope(reply);
  };
  const routed = async (principal: "user" | "model" | "plugin", connectionId: string) => {
    const reply = await dispatchCore(
      ctx,
      frame("client.account.spendReset", { accountId: record.id, creditId: "g1", confirm: true }),
      principal,
      () => false,
      connectionId,
    );
    return reply ? parseRpcEnvelope(reply) : undefined;
  };
  return { id: record.id, direct, routed, posts };
}

const frame = (method: string, params: unknown) => encodeRpcRequest(method, "1", params as never);
const spendParams = (id: string, over: object = {}) => ({
  accountId: id,
  creditId: "g1",
  confirm: true,
  ...over,
});

describe("saved reset requests", () => {
  it("lists credits for a person and spends with confirm", async () => {
    const t = setup("anthropic", () => Response.json({ result: "reset" }));
    expect(await t.direct("client.account.resets", { accountId: t.id })).toMatchObject({
      result: {
        accountId: t.id,
        provider: "anthropic",
        available: 1,
        credits: [{ id: "g1", title: "Weekly", window: "weekly" }],
      },
    });
    expect(await t.direct("client.account.spendReset", spendParams(t.id))).toMatchObject({
      result: { accountId: t.id, creditId: "g1", outcome: "reset" },
    });
    expect(JSON.parse(t.posts[0] ?? "")).toMatchObject({
      grant_id: "g1",
      request_id: expect.any(String),
    });
  });

  it("spends a Codex credit with the same contract", async () => {
    const t = setup("openai-codex", () => Response.json({ code: "already_redeemed" }));
    expect(
      await t.direct("client.account.spendReset", spendParams(t.id, { creditId: "c1" })),
    ).toMatchObject({
      result: { outcome: "already_redeemed" },
    });
  });

  it.each([{ confirm: false }, { confirm: "true" }, { confirm: undefined }])(
    "refuses %j without confirm: true",
    async (over) => {
      const t = setup("anthropic", () => Response.json({ result: "reset" }));
      const params = spendParams(t.id, over);
      if (over.confirm === undefined) delete (params as Record<string, unknown>)["confirm"];
      expect(await t.direct("client.account.spendReset", params)).toMatchObject({
        error: { code: -32602 },
      });
      expect(t.posts).toEqual([]);
    },
  );

  it("turns an unknown Codex code into an error naming the account", async () => {
    const t = setup("openai-codex", () => Response.json({ code: "wibble" }));
    const reply = await t.direct(
      "client.account.spendReset",
      spendParams(t.id, { creditId: "c1" }),
    );
    expect(reply).toMatchObject({
      error: { code: -32010, message: expect.stringContaining(`${t.id}: wibble`) },
    });
  });

  it("names the account and failure without leaking the token", async () => {
    const t = setup("anthropic", () => new Response("no", { status: 429 }));
    const reply = await t.direct("client.account.spendReset", spendParams(t.id));
    expect(reply).toMatchObject({
      error: { code: -32010, message: expect.stringContaining("rate_limited") },
    });
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    const missing = await t.direct("client.account.resets", { accountId: "credential-nope" });
    expect(missing).toMatchObject({
      error: { code: -32010, message: expect.stringContaining("credential-nope") },
    });
    expect(JSON.stringify(missing)).not.toContain(TOKEN);
  });
});

describe("who may spend", () => {
  it("refuses internal user-principal paths whose connection is not a client window", async () => {
    const t = setup("anthropic", () => Response.json({ result: "reset" }));
    for (const synthetic of [
      "agent-wake:s1",
      "plugin-channel:x",
      "queued:q1",
      "command-callback:c",
    ])
      expect(
        await t.direct("client.account.spendReset", spendParams(t.id), synthetic),
        synthetic,
      ).toMatchObject({ error: { code: -32001 } });
    expect(t.posts).toEqual([]);
  });

  it("refuses plugin and model principals at the router even on a window's connection id", async () => {
    const t = setup("anthropic", () => Response.json({ result: "reset" }));
    for (const principal of ["plugin", "model"] as const)
      expect(await t.routed(principal, WINDOW), principal).toMatchObject({
        error: { code: -32001, message: "user principal required" },
      });
    expect(t.posts).toEqual([]);
  });
});
