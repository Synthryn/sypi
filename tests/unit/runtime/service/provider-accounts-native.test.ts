import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { requestGenerateContent } from "../../../../packages/runtime/src/providers/_dialects/generate-content.ts";
import { requestMessages } from "../../../../packages/runtime/src/providers/_dialects/messages.ts";
import { requestResponses } from "../../../../packages/runtime/src/providers/_dialects/responses.ts";
import { answer, requestBody } from "../providers/native-fixtures.ts";
import { nativeProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  ProviderAccounts,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";

interface Seen {
  url: string;
  headers: Headers;
  body: string;
}
const GATEWAY = {
  account: "0123456789abcdef0123456789abcdef",
  gateway: "agents-1",
};
const KEY = "account-key-0123456789";

function setup(respond: (seen: Seen) => Response, env: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-native-accounts-"));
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
type Box = ReturnType<typeof setup>;

const descriptorOf = (id: string) => {
  const descriptor = nativeProvider(id);
  if (descriptor === undefined) throw new Error(`no descriptor ${id}`);
  return descriptor;
};
const account = (
  provider: string,
  optionsJson = "",
  model = descriptorOf(provider).models[0]?.id ?? "m",
) => ({
  provider,
  accountId: `${provider}-main`,
  model,
  optionsJson,
});
const unavailable = () => new Response("", { status: 503 });

/** The saved account's provider, which must be one of the Responses kinds. */
function responsesOf(provider: PrivateRuntimeProvider | undefined) {
  if (
    provider === undefined ||
    provider.kind === "messages" ||
    provider.kind === "generate-content" ||
    provider.kind === "chat-completions" ||
    provider.kind === "bedrock-converse"
  )
    throw new Error("expected a Responses provider");
  return provider;
}

/** Sends one request through the saved account and returns what reached the network. */
async function sendThrough(box: Box, id: string) {
  const provider = box.accounts.providers().at(-1);
  const descriptor = descriptorOf(id);
  const body = requestBody(descriptor);
  if (provider?.kind === "messages")
    await requestMessages({ selection: provider.selection, body }, provider.fetcher);
  else if (provider?.kind === "generate-content")
    await requestGenerateContent({ selection: provider.selection, body }, provider.fetcher);
  else {
    const responses = responsesOf(provider);
    await requestResponses({ selection: responses.selection, body }, responses.fetcher);
  }
  const request = box.seen.at(-1);
  if (request === undefined) throw new Error("no request was sent");
  return {
    provider,
    request,
    body: request.body ? (JSON.parse(request.body) as Record<string, unknown>) : {},
  };
}

describe("native provider accounts", () => {
  it("offers every native provider as routable, flagging the settings an account must bring", () => {
    const entries = providerCatalogue();
    const byId = (id: string) => entries.find((entry) => entry.id === id);
    for (const id of ["responses", "xai-responses", "azure-responses", "meta-responses", "sakana"])
      expect(byId(id)).toMatchObject({ routable: true, status: "offline-tested" });
    expect(byId("azure-responses")?.requires).toEqual(["resourceHost"]);
    expect(byId("cloudflare-ai-gateway")?.requires).toEqual(["account", "gateway"]);
    expect(byId("google-vertex")).toMatchObject({
      auth: "cloud",
      requires: ["vertex.project", "vertex.location"],
    });
    expect(byId("openrouter")).toMatchObject({
      auth: "api-key",
      envKeys: ["OPENROUTER_API_KEY"],
      routable: true,
    });
    expect(byId("messages")).toMatchObject({ auth: "api-key", envKeys: ["ANTHROPIC_API_KEY"] });
  });

  it("routes Sakana through the Responses account and drops what the gateway cannot take", async () => {
    const box = setup(() => answer(descriptorOf("sakana")));
    box.accounts.saveCredential(account("sakana"), KEY);
    const provider = responsesOf(box.accounts.providers().at(-1));
    expect(provider.kind).toBe("responses");
    const body = {
      ...requestBody(descriptorOf("sakana")),
      include: ["reasoning.encrypted_content"],
    };
    await requestResponses({ selection: provider.selection, body }, provider.fetcher);
    const [request] = box.seen;
    expect(request?.url).toBe("https://api.sakana.ai/v1/responses");
    expect(request?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(request?.body ?? "{}")).not.toHaveProperty("include");
  });

  it("keeps the other Responses hosts at the dialect's own address", async () => {
    const meta = setup(() => answer(descriptorOf("meta-responses")));
    meta.accounts.saveCredential(account("meta-responses"), KEY);
    expect((await sendThrough(meta, "meta-responses")).request.url).toBe(
      "https://api.meta.ai/v1/responses",
    );
    const openai = setup(() => answer(descriptorOf("responses")));
    openai.accounts.saveCredential(account("responses"), KEY);
    const sent = await sendThrough(openai, "responses");
    expect(sent.request.url).toBe("https://api.openai.com/v1/responses");
    expect(sent.request.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("binds Azure to its resource host and refuses an account without one", async () => {
    const box = setup(() => answer(descriptorOf("azure-responses")));
    expect(() => box.accounts.binding(account("azure-responses", "", "gpt-deploy"))).toThrow(
      /resourceHost/u,
    );
    box.accounts.saveCredential(
      account(
        "azure-responses",
        JSON.stringify({ "azure-responses": { resourceHost: "contoso.openai.azure.com" } }),
        "gpt-deploy",
      ),
      KEY,
    );
    const { request } = await sendThrough(box, "azure-responses");
    expect(request.url).toBe("https://contoso.openai.azure.com/openai/v1/responses");
    expect(request.headers.get("api-key")).toBe(KEY);
  });

  it("sends Messages hosts to their own address with the header each documents", async () => {
    const minimax = setup(() => answer(descriptorOf("minimax-anthropic")));
    minimax.accounts.saveCredential(account("minimax-anthropic"), KEY);
    const first = await sendThrough(minimax, "minimax-anthropic");
    expect(first.request.url).toBe("https://api.minimax.io/anthropic/v1/messages");
    expect(first.request.headers.get("x-api-key")).toBe(KEY);
    const zai = setup(() => answer(descriptorOf("zai-anthropic")));
    zai.accounts.saveCredential(account("zai-anthropic"), KEY);
    const second = await sendThrough(zai, "zai-anthropic");
    expect(second.request.url).toBe("https://api.z.ai/api/anthropic/v1/messages");
    expect(second.request.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(second.request.headers.has("x-api-key")).toBe(false);
    const vercel = setup(() => answer(descriptorOf("vercel-ai-gateway")));
    vercel.accounts.saveCredential(account("vercel-ai-gateway"), KEY);
    expect((await sendThrough(vercel, "vercel-ai-gateway")).request.url).toBe(
      "https://ai-gateway.vercel.sh/v1/messages",
    );
  });

  it("keeps the default output limit when a Messages account brings other settings", async () => {
    const box = setup(() => answer(descriptorOf("cloudflare-ai-gateway")));
    box.accounts.saveCredential(
      account("cloudflare-ai-gateway", JSON.stringify({ route: GATEWAY })),
      KEY,
    );
    const { provider, request } = await sendThrough(box, "cloudflare-ai-gateway");
    expect(provider).toMatchObject({ kind: "messages", maxOutputTokens: 4096 });
    expect(request.url).toBe(
      `https://gateway.ai.cloudflare.com/v1/${GATEWAY.account}/${GATEWAY.gateway}/anthropic/v1/messages`,
    );
  });

  it("refuses missing, malformed or misplaced route settings", () => {
    const box = setup(unavailable);
    const gateway = (route: unknown) => account("cloudflare-ai-gateway", JSON.stringify({ route }));
    expect(() => box.accounts.binding(account("cloudflare-ai-gateway"))).toThrow(
      /account, gateway/u,
    );
    expect(() => box.accounts.binding(gateway({ account: "short", gateway: "agents-1" }))).toThrow(
      /valid account settings/u,
    );
    expect(() => box.accounts.binding(gateway({ ...GATEWAY, extra: "x" }))).toThrow(
      /valid account settings/u,
    );
    expect(() =>
      box.accounts.binding(gateway({ account: GATEWAY.account, gateway: "../evil" })),
    ).toThrow(/valid account settings/u);
    expect(() =>
      box.accounts.binding({
        ...account("minimax-anthropic"),
        optionsJson: JSON.stringify({ route: GATEWAY }),
      }),
    ).toThrow(/no route settings/u);
  });

  it("lists Gemini models with the key in its header and keeps built-ins when the host is down", async () => {
    const live = setup(() =>
      Response.json({
        models: [
          {
            name: "models/gemini-9-pro",
            displayName: "Gemini 9 Pro",
            inputTokenLimit: 2_000_000,
            outputTokenLimit: 64_000,
            supportedGenerationMethods: ["generateContent"],
          },
          { name: "models/embed-1", supportedGenerationMethods: ["embedContent"] },
        ],
      }),
    );
    const saved = live.accounts.saveCredential(account("generate-content"), KEY);
    expect(await live.accounts.models(saved.id)).toMatchObject([
      {
        id: "gemini-9-pro",
        name: "Gemini 9 Pro",
        contextWindow: 2_000_000,
        maxOutputTokens: 64_000,
        source: "provider-list",
      },
    ]);
    expect(live.seen[0]?.headers.get("x-goog-api-key")).toBe(KEY);
    expect(live.seen[0]?.url).not.toContain(KEY);
    const down = setup(unavailable);
    const record = down.accounts.saveCredential(account("generate-content"), KEY);
    const models = await down.accounts.models(record.id);
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((model) => model.source === "built-in")).toBe(true);
  });

  it("lists Anthropic API models with x-api-key, not a bearer token", async () => {
    const box = setup(() =>
      Response.json({ data: [{ id: "claude-x-1", display_name: "Claude X" }] }),
    );
    const saved = box.accounts.saveCredential(account("messages"), KEY);
    expect(await box.accounts.models(saved.id)).toMatchObject([{ id: "claude-x-1" }]);
    expect(box.seen[0]?.headers.get("x-api-key")).toBe(KEY);
    expect(box.seen[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(box.seen[0]?.headers.has("authorization")).toBe(false);
  });

  it("takes a key from the environment and refuses to guess when there is none", () => {
    const withEnv = setup(unavailable, { GEMINI_API_KEY: "env-gemini-key-0123" });
    expect(() => withEnv.accounts.saveCredential(account("generate-content"), "")).not.toThrow();
    const without = setup(unavailable);
    expect(() => without.accounts.saveCredential(account("generate-content"), "")).toThrow(
      /GEMINI_API_KEY/u,
    );
  });

  it("makes Vertex a cloud-credential provider: a key, or no credential, is refused", () => {
    const box = setup(unavailable);
    const routed = account(
      "google-vertex",
      JSON.stringify({ vertex: { project: "my-project-1", location: "us-central1" } }),
    );
    expect(() => box.accounts.binding(account("google-vertex"))).toThrow(
      /project, location|vertex\.project/u,
    );
    expect(() => box.accounts.saveCredential(routed, "")).toThrow(/cloud credential/u);
    expect(() => box.accounts.saveCredential(routed, KEY)).toThrow(/cloud credential/u);
    expect(box.accounts.binding(routed)).toMatchObject({ kind: "generate-content" });
  });
});
