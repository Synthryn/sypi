import { describe, expect, it } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { hostTransport } from "../../../../packages/runtime/src/providers/registry.ts";
import { setup, signIn, type Box } from "./host-accounts-fixtures.ts";
import { providerCatalogue } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const KEY = "scoped-key-0123456789abcdefghij";
const CF = "0123456789abcdef0123456789abcdef";
const chunk = {
  id: "c",
  object: "chat.completion.chunk",
  created: 1,
  model: "m",
  choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
};
const reply = () =>
  new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });

interface Case {
  provider: string;
  setting: string;
  good: [string, string];
  bad: string[];
  chat: (value: string) => string;
  models?: (value: string) => string;
}
const CASES: Case[] = [
  {
    provider: "cloudflare-workers-ai",
    setting: "account",
    good: [CF, "fedcba9876543210fedcba9876543210"],
    bad: ["", "short", CF.toUpperCase(), `${CF}/x`, `${CF}0`],
    chat: (v) => `https://api.cloudflare.com/client/v4/accounts/${v}/ai/v1/chat/completions`,
  },
  {
    provider: "snowflake-cortex",
    setting: "host",
    good: ["myorg-myacct.snowflakecomputing.com", "xy12345.eu-west-1.snowflakecomputing.com"],
    bad: [
      "",
      "snowflakecomputing.com",
      "evil.example",
      "a.snowflakecomputing.com.evil.example",
      "a.snowflakecomputing.com/x",
      "https://a.snowflakecomputing.com",
      "a@b.snowflakecomputing.com",
    ],
    chat: (v) => `https://${v}/api/v2/cortex/v1/chat/completions`,
  },
  {
    provider: "modal",
    setting: "host",
    good: ["acme--llm-serve.modal.run", "acme--other-serve.modal.run"],
    bad: [
      "",
      "modal.run",
      "acme.modal.run.evil.example",
      "acme--llm-serve.modal.run/x",
      "evil.example",
    ],
    chat: (v) => `https://${v}/v1/chat/completions`,
    models: (v) => `https://${v}/v1/models`,
  },
  {
    provider: "bedrock-mantle",
    setting: "region",
    good: ["us-east-1", "ap-southeast-2"],
    bad: ["", "useast1", "us-east-1.evil.example", "us-east-1/x", "US-EAST-1"],
    chat: (v) => `https://bedrock-mantle.${v}.api.aws/v1/chat/completions`,
    models: (v) => `https://bedrock-mantle.${v}.api.aws/v1/models`,
  },
];

const account = (c: Case, value: string, extra: Record<string, unknown> = {}) => ({
  provider: c.provider,
  accountId: "acct",
  model: "some-model",
  optionsJson: JSON.stringify({ route: { [c.setting]: value, ...extra } }),
});
const chatOf = async (box: Box) => {
  const provider = box.accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
    provider.fetcher,
  );
};

describe.each(CASES)("$provider accounts", (c) => {
  it("posts to the account's own https address with the key as a bearer token", async () => {
    expect(c.good).not.toHaveLength(0);
    for (const value of c.good) {
      const box = setup(() => reply());
      box.accounts.saveCredential(account(c, value), KEY);
      const result = await chatOf(box);
      expect(result.status).toBe("completed");
      expect(box.seen[0]?.url).toBe(c.chat(value));
      expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    }
  });

  it("refuses a missing, malformed or smuggled setting before storing anything", () => {
    expect(c.bad).not.toHaveLength(0);
    for (const value of c.bad) {
      const box = setup(() => reply());
      expect(() => box.accounts.saveCredential(account(c, value), KEY), value).toThrow(
        "account settings",
      );
      expect(box.accounts.auth.store.records()).toHaveLength(0);
    }
    const box = setup(() => reply());
    expect(() =>
      box.accounts.saveCredential({ ...account(c, c.good[0]), optionsJson: "" }, KEY),
    ).toThrow("account settings");
    expect(() => box.accounts.saveCredential(account(c, c.good[0], { extra: "x" }), KEY)).toThrow(
      "account settings",
    );
  });

  it("is offered with its setting, offline-tested, and keeps the setting with the credential", () => {
    const entry = providerCatalogue().find((candidate) => candidate.id === c.provider);
    expect(entry).toMatchObject({
      auth: "api-key",
      requires: [`route.${c.setting}`],
      status: "offline-tested",
    });
    const box = setup(() => reply());
    const saved = box.accounts.saveCredential(account(c, c.good[0]), KEY);
    expect(JSON.parse(saved.binding.optionsJson ?? "{}")).toMatchObject({
      route: { [c.setting]: c.good[0] },
    });
  });

  it("refuses any request the dialect did not address to the provider's own route", async () => {
    const host = hostTransport(c.provider);
    expect(host).toBeDefined();
    const binding = setup(() => reply()).accounts.binding(account(c, c.good[0]));
    await expect(async () =>
      host?.send(
        {
          url: "https://evil.example/v1/chat/completions",
          method: "POST",
          headers: new Headers({ authorization: `Bearer ${KEY}` }),
          body: "{}",
          signal: null,
        },
        {
          fetcher: () => {
            throw new Error("must not send");
          },
          token: KEY,
          binding,
          settings: { [c.setting]: c.good[0] },
          now: Date.now,
          protect: () => undefined,
        },
      ),
    ).rejects.toThrow("provider route");
  });
});

describe.each(CASES.filter((c) => c.models !== undefined))("$provider listing", (c) => {
  it("lists models from the account's own address", async () => {
    const box = setup(() => Response.json({ data: [{ id: "listed-model", max_model_len: 8192 }] }));
    const record = signIn(box, account(c, c.good[0]), { type: "api-key", apiKey: KEY });
    const models = await box.accounts.models(record.id);
    expect(box.seen[0]?.url).toBe(c.models?.(c.good[0]));
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(models).toMatchObject([{ id: "listed-model", source: "provider-list" }]);
  });
});

describe.each(CASES.filter((c) => c.models === undefined))("$provider without a listing", (c) => {
  it("offers the built-in models without contacting any host", async () => {
    const box = setup(() => reply());
    const record = signIn(box, account(c, c.good[0]), { type: "api-key", apiKey: KEY });
    const models = await box.accounts.models(record.id);
    expect(box.seen).toHaveLength(0);
    expect(models.length).toBeGreaterThan(0);
  });
});
