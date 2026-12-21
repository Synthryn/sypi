import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { runtimePolicy, sendPolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const CATALOG_HOSTS = ["models.dev", "pi.dev", "openrouter.ai"];
const KNOWN_HOSTS = [...CATALOG_HOSTS, "api.deepseek.com"];
const ALL_SOURCES = '[models]\nsources = "provider,models.dev,pi.dev,openrouter"\n';

/**
 * The three catalogs disagree on every field, and each lower source also supplies one field no
 * higher source has, so the merged model shows the per-field winner order. models.dev offers four
 * efforts for DeepSeek's model; DeepSeek's wire phrases only low, high and max.
 */
function answer(url: string): Response {
  const host = new URL(url).hostname;
  if (host === "models.dev")
    return Response.json({
      deepseek: {
        models: {
          "deepseek-v4-pro": {
            name: "DeepSeek V4 Pro",
            reasoning: true,
            reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "max"] }],
            limit: { context: 100_000 },
          },
        },
      },
    });
  if (host === "pi.dev")
    return Response.json({
      deepseek: {
        "deepseek-v4-pro": {
          name: "pi.dev name",
          reasoning: true,
          thinkingLevelMap: { low: "low", high: "high" },
          contextWindow: 200_000,
          maxTokens: 8_000,
        },
      },
    });
  if (host === "openrouter.ai")
    return Response.json({
      data: [
        {
          id: "deepseek/deepseek-v4-pro",
          name: "OpenRouter name",
          reasoning: { supported_efforts: ["max"] },
          context_length: 300_000,
          top_provider: { max_completion_tokens: 16_000 },
          pricing: { prompt: "0.000001", completion: "0.000002" },
        },
      ],
    });
  if (host === "api.deepseek.com")
    return Response.json({ object: "list", data: [{ id: "deepseek-v4-pro" }] });
  throw new Error(`unexpected request to ${url}`);
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/** A runtime whose every outbound request is counted, driven by the app's own settings and policy. */
async function start() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-model-sources-"));
  const home = join(root, "home"),
    workspace = join(root, "work"),
    stateDirectory = join(root, "state");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    return Promise.resolve(answer(url));
  };
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  cleanup = async () => {
    await client.close();
    await app.close();
    globalThis.fetch = original;
    rmSync(root, { recursive: true, force: true });
    // A failed fetch can be swallowed by a best-effort catalog refresh, so strays are checked here too.
    expect(urls.filter((url) => !KNOWN_HOSTS.includes(new URL(url).hostname))).toEqual([]);
  };
  const peer = createRemoteProfilePeer(client);
  await peer.openWorkspace();
  let sequence = 0;
  const request = async (method: string, params: ControlObject) => {
    const reply = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `sources-${++sequence}`, params)),
    );
    if (!("result" in reply)) throw new Error(JSON.stringify(reply));
    return reply.result;
  };
  /** Sends the runtime the policy the app derives from `toml` as its global settings file. */
  const configure = async (toml: string) => {
    writeFileSync(join(home, "config", "a.toml"), toml);
    const settings = new Settings({ registry: SETTINGS, home, workspace, profile: "work" });
    // Model roles go to the profile, not the runtime, exactly as connect.ts splits them off.
    const { modelRoles: _roles, ...policy } = runtimePolicy(configFrom(settings, home));
    expect(await sendPolicy(request, policy as unknown as ControlObject)).toEqual({ ok: true });
  };
  const catalogRequests = () =>
    urls.filter((url) => CATALOG_HOSTS.includes(new URL(url).hostname)).length;
  if (peer.providerAuth === undefined) throw new Error("the remote peer offers provider sign-in");
  const auth = peer.providerAuth.bind(peer);
  return { auth, configure, catalogRequests };
}

const deepseek = { provider: "deepseek", accountId: "main", model: "", optionsJson: "" };

it("default settings list models from the provider alone and ask no catalog", async () => {
  const { auth, configure, catalogRequests } = await start();
  await configure("");
  const saved = await auth({
    action: "api-key",
    account: deepseek,
    apiKey: "sk-live-0123456789",
  });
  expect(saved.models?.map((model) => model.id)).toEqual(["deepseek-v4-pro"]);
  expect(saved.models?.[0]?.reasoning ?? null).toBeNull();
  expect(catalogRequests()).toBe(0);
});

it("offline asks no catalog even with every source turned on", async () => {
  const { auth, configure, catalogRequests } = await start();
  await configure(`${ALL_SOURCES}[privacy]\noffline = true\n`);
  await auth({ action: "api-key", account: deepseek, apiKey: "sk-live-0123456789" });
  expect(catalogRequests()).toBe(0);
});

it("every source on asks each catalog once and offers only the efforts the wire phrases", async () => {
  const { auth, configure, catalogRequests } = await start();
  await configure(ALL_SOURCES);
  const saved = await auth({
    action: "api-key",
    account: deepseek,
    apiKey: "sk-live-0123456789",
  });
  expect(catalogRequests()).toBe(3);
  const model = saved.models?.find((entry) => entry.id === "deepseek-v4-pro");
  // Each field comes from the first source that has it: the provider, models.dev, pi.dev, OpenRouter.
  expect(model?.reasoning?.efforts).toEqual(["low", "high", "max"]);
  expect(model?.contextWindow).toBe(1_000_000);
  expect(model?.maxOutputTokens).toBe(8_000);
  expect(model?.pricing).toEqual({ input: 1, output: 2 });
});
