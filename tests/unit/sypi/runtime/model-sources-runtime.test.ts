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
const ALL_SOURCES = '[models]\nsources = "provider,models.dev,pi.dev,openrouter"\n';

/** models.dev offers four efforts for DeepSeek's model; DeepSeek's wire phrases only low, high and max. */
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
          },
        },
      },
    });
  if (host === "pi.dev") return Response.json({});
  if (host === "openrouter.ai") return Response.json({ data: [] });
  return Response.json({ object: "list", data: [{ id: "deepseek-v4-pro" }] });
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
  expect(saved.models?.find((model) => model.id === "deepseek-v4-pro")?.reasoning?.efforts).toEqual(
    ["low", "high", "max"],
  );
});
