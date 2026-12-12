import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { type FakeModel, startFakeOpenRouter } from "../../../helpers/fake-openrouter.ts";

const KEY = "sk-check-0123456789abcdefghij";
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const accountOf = (provider: string) => ({
  provider,
  accountId: provider,
  model: "m",
  optionsJson: "",
});

function directories() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-key-check-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  return { state, workspace };
}

/** An OpenAI-compatible host that accepts one key and lists two models. */
async function host(): Promise<{ url: string; seen: IncomingMessage[] }> {
  const seen: IncomingMessage[] = [];
  const server = createServer((request, response) => {
    seen.push(request);
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end('{"error":"bad key"}');
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "alpha-1" }, { id: "beta-2" }] }));
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  cleanup.push(async () => {
    server.close();
    await once(server, "close");
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1/chat/completions`, seen };
}

async function signIn(
  url: string,
  apiKey: string,
  model = "alpha-1",
  provider = "custom-endpoint",
) {
  const { state, workspace } = directories();
  const app = await startPrivateRuntimeApplication({
    stateDirectory: state,
    workspaceDirectory: workspace,
  });
  cleanup.push(() => app.close());
  const connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  cleanup.push(() => connection.close());
  const peer = createRemoteProfilePeer(connection);
  await peer.openWorkspace();
  const auth = peer.providerAuth?.bind(peer);
  if (auth === undefined) throw new Error("the service peer has no provider sign-in");
  const account = {
    provider,
    accountId: provider,
    model,
    optionsJson:
      provider === "custom-endpoint" ? JSON.stringify({ route: { url, confirm: "" } }) : "",
  };
  const answer = await auth({ action: "api-key", account, apiKey }).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, message: (error as Error).message }),
  );
  const after = await auth({ action: "list" });
  return { answer, stored: after.accounts };
}

describe("a pasted key is checked with the provider before it is stored", () => {
  it("refuses a key the host rejects, names the host and status, and stores nothing", async () => {
    const server = await host();
    const { answer, stored } = await signIn(server.url, "sk-wrong-0123456789abcdefghij");
    expect(answer).toMatchObject({ ok: false });
    expect(answer.ok ? "" : answer.message).toContain(
      "Custom endpoint rejected the key (HTTP 401)",
    );
    expect(stored).toEqual([]);
    expect(server.seen.map((request) => request.url)).toEqual(["/v1/models"]);
  });

  it("stores a key the host accepts and answers with the models it lists", async () => {
    const server = await host();
    const { answer, stored } = await signIn(server.url, KEY);
    expect(answer.ok).toBe(true);
    expect(answer.ok ? answer.value.models?.map((model) => model.id) : []).toEqual([
      "alpha-1",
      "beta-2",
    ]);
    expect(stored.map((entry) => entry.provider)).toEqual(["custom-endpoint"]);
  });

  it("starts an account with no model yet on the first model the key lists", async () => {
    const server = await host();
    const { answer, stored } = await signIn(server.url, KEY, "");
    expect(answer.ok).toBe(true);
    expect(stored.map((entry) => entry.model)).toEqual(["alpha-1"]);
  });

  it("says the host could not be reached when nothing answers, and stores nothing", async () => {
    const server = await host();
    const closed = server.url.replace(/:\d+\//u, ":1/");
    const { answer, stored } = await signIn(closed, KEY);
    expect(answer.ok ? "" : answer.message).toContain(
      "Couldn't reach Custom endpoint; the key was not saved",
    );
    expect(stored).toEqual([]);
  });
});

/** A fake OpenRouter the runtime reaches in place of openrouter.ai. */
async function routeToFakeRouter(models?: readonly FakeModel[]) {
  const router = await startFakeOpenRouter(models);
  cleanup.push(() => router.close());
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = /^https:\/\/openrouter\.ai(\/.*)$/u.exec(url)?.[1];
    return real(path === undefined ? input : router.origin + path, init);
  });
  cleanup.push(() => void vi.unstubAllGlobals());
  return router;
}

describe("an OpenRouter key pasted with no model chosen yet", () => {
  it("is saved when the router lists a full catalogue, and the sign-in answer offers every model", async () => {
    const catalogue = Array.from({ length: 1200 }, (_, i) => ({
      id: `vendor-${i % 40}/model-${i}-${"x".repeat(40)}`,
      name: `Vendor ${i % 40}: Model ${i} with a long marketing name ${"y".repeat(60)}`,
      supported_parameters: ["tools", "reasoning", "include_reasoning", "max_tokens"],
      context_length: 200_000,
    }));
    await routeToFakeRouter(catalogue);
    const { answer, stored } = await signIn("", KEY, "", "openrouter");
    if (!answer.ok) throw new Error(answer.message);
    expect(stored.map((entry) => entry.provider)).toEqual(["openrouter"]);
    expect(answer.value.models).toHaveLength(1200);
  });
});

describe("an OpenRouter key whose account allows fewer models than the router serves", () => {
  it("answers with the allowed models and says why the rest are missing", async () => {
    const router = await routeToFakeRouter();
    router.allow("z-ai/glm-5", "openai/gpt-5.2");
    const { answer, stored } = await signIn("", KEY, "", "openrouter");
    if (!answer.ok) throw new Error(answer.message);
    expect(answer.value.models?.map((model) => model.id)).toEqual(["z-ai/glm-5", "openai/gpt-5.2"]);
    // The built-in default is not allowed here, so the account starts on a model the key reaches.
    expect(stored.map((entry) => entry.model)).toEqual(["z-ai/glm-5"]);
    expect(answer.value.narrowed).toEqual({
      notice:
        "Showing the 2 models your OpenRouter account allows. Change providers at openrouter.ai/settings/privacy",
      models: [
        "deepseek/deepseek-v4.1-flash-1017",
        "anthropic/claude-sonnet-4.6",
        "meta-llama/plain",
      ],
    });
  });
});

describe("each provider is asked in its own way", () => {
  const asked = (status: number) => {
    const { state, workspace } = directories();
    const seen: { url: string; headers: Headers }[] = [];
    const accounts = new ProviderAccounts(state, workspace, async (input, init) => {
      seen.push({
        url: input instanceof Request ? input.url : String(input),
        headers: new Headers(init?.headers),
      });
      return Response.json({ data: [] }, { status });
    });
    return { accounts, seen };
  };

  it("checks an OpenRouter key against its key endpoint with a bearer token", async () => {
    const box = asked(401);
    await expect(box.accounts.verifyKey(accountOf("openrouter"), KEY)).rejects.toThrow(
      "OpenRouter rejected the key (HTTP 401)",
    );
    expect(box.seen[0]?.url).toBe("https://openrouter.ai/api/v1/key");
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("checks an Anthropic API key on its model list with its own key header and version", async () => {
    const box = asked(200);
    await box.accounts.verifyKey(accountOf("messages"), KEY);
    expect(new URL(box.seen[0]?.url ?? "").pathname).toBe("/v1/models");
    expect(box.seen[0]?.headers.get("x-api-key")).toBe(KEY);
    expect(box.seen[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(box.seen[0]?.headers.has("authorization")).toBe(false);
  });

  it("reports a host error that is not a refusal without calling the key wrong", async () => {
    const box = asked(500);
    await expect(box.accounts.verifyKey(accountOf("openrouter"), KEY)).rejects.toThrow(
      "OpenRouter answered HTTP 500; the key was not saved",
    );
  });
});
