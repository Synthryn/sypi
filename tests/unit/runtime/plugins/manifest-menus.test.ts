import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:review",
  id: "review",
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
  commands: [{ id: "review", name: "review", description: "Review changes" }],
  tools: [],
  hooks: [],
  ui: { portable: true, surfaces: [] },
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
const item = { id: "review-file", target: "path", label: "Review this file", command: "review" };

async function disclose(menus: unknown) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-menus-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, menus }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("carries context menu items to the disclosed manifest", async () => {
  const result = await disclose([item]);
  expect(result.status).toBe("disclosed");
  expect(result.status === "disclosed" ? result.manifests[0]?.menus : undefined).toEqual([item]);
});

it("carries a prefill and refuses an empty, padded or oversized one", async () => {
  const prefilled = { ...item, prefill: "save name" };
  const result = await disclose([prefilled]);
  expect(result.status === "disclosed" ? result.manifests[0]?.menus : undefined).toEqual([
    prefilled,
  ]);
  for (const prefill of ["", " save", "save ", "x".repeat(129), 3]) {
    expect((await disclose([{ ...item, prefill }])).status).not.toBe("disclosed");
  }
});

it("refuses an item with an unknown target, an unknown command, a repeated id or an extra key", async () => {
  for (const menus of [
    [{ ...item, target: "tool" }],
    [{ ...item, command: "missing" }],
    [item, { ...item, label: "Again" }],
    [{ ...item, hint: "x" }],
    [{ ...item, label: "" }],
    Array.from({ length: 17 }, (_, at) => ({ ...item, id: `item-${at}` })),
  ]) {
    expect((await disclose(menus)).status).not.toBe("disclosed");
  }
});
