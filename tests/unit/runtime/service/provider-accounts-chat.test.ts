import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { chatProviderIdFor } from "../../../../packages/runtime/src/context/request-provider-ids.ts";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { captureChatCompletionsOptions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions-options.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import {
  ProviderAccounts,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Seen {
  url: string;
  headers: Headers;
  body: string;
}

function setup(respond: (seen: Seen) => Response, env: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chat-accounts-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const seen: Seen[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const entry = {
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    seen.push(entry);
    return respond(entry);
  };
  return { accounts: new ProviderAccounts(state, workspace, fetcher, undefined, env), seen };
}

const builtIn = (provider: string) => chatProvider(provider)?.defaultModel ?? "";
const account = (provider: string, model = builtIn(provider), optionsJson = "") => ({
  provider,
  accountId: `${provider}-main`,
  model,
  optionsJson,
});
const sha = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const unavailable = () => new Response("", { status: 503 });
const listing = (...ids: string[]) =>
  Response.json({ object: "list", data: ids.map((id) => ({ id })) });

/** Sends one request through the account's provider and returns what reached the network. */
async function sendThrough(box: ReturnType<typeof setup>) {
  const provider = box.accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  await requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
    provider.fetcher,
  );
  const request = box.seen.at(-1);
  if (request === undefined) throw new Error("no request was sent");
  return { provider, request };
}

describe("registry providers as accounts", () => {
  it.each([
    ["groq", "https://api.groq.com/openai/v1/chat/completions"],
    ["deepseek", "https://api.deepseek.com/chat/completions"],
    ["xai", "https://api.x.ai/v1/chat/completions"],
  ])("routes a %s account to its endpoint with the saved key", async (id, endpoint) => {
    const box = setup(unavailable);
    box.accounts.saveCredential(account(id), "sk-live-0123456789");
    const { provider, request } = await sendThrough(box);
    expect(provider.service).toBe(id);
    expect(request.url).toBe(endpoint);
    expect(request.headers.get("authorization")).toBe("Bearer sk-live-0123456789");
  });

  it("makes a keyless Ollama account that sends no credential to the loopback server", async () => {
    const box = setup(unavailable);
    const record = box.accounts.saveCredential(account("ollama"), "");
    expect(record.binding.kind).toBe("chat-completions");
    const { provider, request } = await sendThrough(box);
    expect(provider.service).toBe("local");
    expect(request.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(request.headers.has("authorization")).toBe(false);
    expect(JSON.parse(request.body)).toMatchObject({ stream_options: { include_usage: true } });
  });

  it("refuses a key for a keyless local server and a missing key for a hosted one", () => {
    const box = setup(unavailable);
    expect(() => box.accounts.saveCredential(account("ollama"), "sk-oops-0123456789")).toThrow(
      /does not take an API key/u,
    );
    expect(() => box.accounts.saveCredential(account("groq"), "")).toThrow(
      /needs an API key.*GROQ_API_KEY/u,
    );
  });

  it("takes the key from the provider's environment variable when none is pasted", async () => {
    const box = setup(unavailable, { XAI_API_KEY: "env-key-0123456789" });
    box.accounts.saveCredential(account("xai"), "");
    const { request } = await sendThrough(box);
    expect(request.headers.get("authorization")).toBe("Bearer env-key-0123456789");
  });

  it("keeps vLLM keyless without a key and sends the bearer when one is saved", async () => {
    const keyless = setup(unavailable);
    keyless.accounts.saveCredential(account("vllm"), "");
    expect((await sendThrough(keyless)).request.headers.has("authorization")).toBe(false);
    const keyed = setup(unavailable);
    keyed.accounts.saveCredential(account("vllm"), "vllm-key-0123456789");
    const { request } = await sendThrough(keyed);
    expect(request.headers.get("authorization")).toBe("Bearer vllm-key-0123456789");
    expect(request.url).toBe("http://127.0.0.1:8000/v1/chat/completions");
  });

  it("refuses an unknown provider", () => {
    const box = setup(unavailable);
    expect(() => box.accounts.binding(account("not-a-provider", "m"))).toThrow(
      "Unsupported provider",
    );
  });

  it("asks for the settings a descriptor cannot default", () => {
    const box = setup(unavailable);
    expect(() => box.accounts.binding(account("coreweave", "m"))).toThrow(/team, project/u);
  });

  it("lists models live with the saved key and falls back to the built-in ones", async () => {
    const live = setup(() => listing("llama-live"));
    const record = live.accounts.saveCredential(account("groq"), "sk-live-0123456789");
    const models = await live.accounts.models(record.id);
    expect(models.map((model) => [model.id, model.source])).toEqual([
      ["llama-live", "provider-list"],
    ]);
    expect(live.seen[0]?.headers.get("authorization")).toBe("Bearer sk-live-0123456789");

    const down = setup(unavailable);
    const local = down.accounts.saveCredential(account("ollama"), "");
    const fallback = await down.accounts.models(local.id);
    expect(fallback.map((model) => model.source)).toEqual(["built-in"]);
    expect(down.seen[0]?.headers.has("authorization")).toBe(false);
  });

  it("keeps the binding ids of services that existed before the registry", () => {
    expect(chatProviderIdFor("groq", "m", undefined)).toBe("groq-chat-completions");
    expect(chatProviderIdFor("openai", undefined, undefined)).toBe("openai-chat-completions");
    expect(chatProviderIdFor("siliconflow-cn", "m", undefined)).toBe(
      "siliconflow-cn-chat-completions",
    );
    expect(chatProviderIdFor("xai", "m", undefined)).toBe("xai-chat-completions");
    const local = captureChatCompletionsOptions({
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:1/v1/x",
        capabilities: "functions",
        responseMode: "sse",
      },
    });
    expect(chatProviderIdFor("local", "m", local)).toBe(
      `local-chat-completions:${sha(["m", "http://127.0.0.1:1/v1/x", "functions", "sse"])}`,
    );
  });

  it("lists every chat provider for a login picker, all routable", () => {
    const entries = providerCatalogue();
    const byId = (id: string) => entries.find((entry) => entry.id === id);
    expect(entries.filter((entry) => chatProvider(entry.id) !== undefined)).toHaveLength(69);
    expect(byId("groq")).toMatchObject({
      auth: "api-key",
      routable: true,
      status: "offline-tested",
    });
    expect(byId("xai-oauth")).toMatchObject({ auth: "api-key", routable: true });
    expect(byId("ollama")).toMatchObject({ auth: "keyless", routable: true });
    expect(byId("vllm")).toMatchObject({ auth: "optional-key", envKeys: ["VLLM_API_KEY"] });
    expect(byId("coreweave")?.requires).toEqual(["team", "project"]);
    expect(entries.filter((entry) => !entry.routable)).toEqual([]);
  });
});
