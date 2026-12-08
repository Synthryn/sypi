import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:viewer",
  id: "viewer",
  version: "1.0.0",
  digest: `sha256:${"c".repeat(64)}`,
};
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  commands: [{ id: "viewer", name: "review", description: "Review changes" }],
  tools: [],
  hooks: [],
  state: { schema: 1, concurrentGenerationWrites: false },
  requestedCapabilities: [],
  impact: {
    staticPrompt: [],
    conditionalPrompt: [],
    modelCalls: { beforeInvocation: "none", afterInvocation: "workflow-dependent" },
    contextBytes: { status: "unknown" },
    tokens: { status: "unknown" },
  },
};
async function disclose(ui: Record<string, unknown>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-modes-"));
  try {
    await writeFile(
      join(root, "plugin.json"),
      JSON.stringify({ ...base, ui: { portable: true, surfaces: [], ...ui } }),
    );
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("carries ui.modes to the disclosed manifest, and leaves it absent (both) by default", async () => {
  for (const modes of [["full"], ["minimal"], ["full", "minimal"]]) {
    const result = await disclose({ modes });
    expect(result.status).toBe("disclosed");
    expect(result.status === "disclosed" ? result.manifests[0]?.ui.modes : undefined).toEqual(
      modes,
    );
  }
  const plain = await disclose({});
  expect(plain.status === "disclosed" ? plain.manifests[0]?.ui.modes : "x").toBeUndefined();
});

it("refuses an unknown, repeated, empty or non-list mode as invalid-metadata", async () => {
  for (const modes of [["compact"], ["full", "full"], [], "full", [1]]) {
    const result = await disclose({ modes });
    expect(result, JSON.stringify(modes)).toMatchObject({
      status: "rejected",
      reason: "invalid-metadata",
    });
  }
});
