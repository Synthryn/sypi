import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:chat",
  id: "chat",
  version: "1.0.0",
  digest: `sha256:${"c".repeat(64)}`,
};
const text = (id: string) => ({ id, kind: "text", label: id });
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  commands: [],
  tools: [],
  hooks: [],
  ui: { portable: true, surfaces: [] },
  state: { schema: 1, concurrentGenerationWrites: false },
  requestedCapabilities: ["channel"],
  settings: [text("chatSenders"), text("chatApprovers")],
  impact: {
    staticPrompt: [],
    conditionalPrompt: [],
    modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
    contextBytes: { status: "unknown" },
    tokens: { status: "unknown" },
  },
};
const channel = { id: "chat", label: "Chat", hosts: ["*.chat.example"] };

async function disclose(over: Record<string, unknown>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-channels-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, ...over }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("carries a declared channel to the disclosed manifest", async () => {
  const result = await disclose({ channels: [channel] });
  expect(result.status === "disclosed" ? result.manifests[0]?.channels : undefined).toEqual([
    channel,
  ]);
});

it("refuses a channel without the capability, the two sender settings, or sound hosts", async () => {
  const refused = [
    { channels: [channel], requestedCapabilities: [] },
    { channels: [channel], settings: [text("chatSenders")] },
    {
      channels: [channel],
      settings: [text("chatSenders"), { ...text("chatApprovers"), kind: "boolean" }],
    },
    { channels: [] },
    { channels: [{ ...channel, hosts: [] }] },
    { channels: [{ ...channel, hosts: ["https://a.example"] }] },
    { channels: [{ ...channel, hosts: ["*"] }] },
    { channels: [{ ...channel, id: "Chat" }] },
    { channels: [channel, channel] },
    { channels: [{ ...channel, extra: 1 }] },
  ];
  for (const over of refused) expect((await disclose(over)).status).not.toBe("disclosed");
});
