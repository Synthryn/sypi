import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:undoer",
  id: "undoer",
  version: "1.0.0",
  digest: `sha256:${"d".repeat(64)}`,
};
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  commands: [{ id: "undo-hunk", name: "undo-hunk", description: "Undo one change" }],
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
const item = { role: "goal-control", command: "undo-hunk" };

async function disclose(provides: unknown) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-provides-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, provides }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("carries the roles a package fills to the disclosed manifest", async () => {
  const result = await disclose([item]);
  expect(result.status).toBe("disclosed");
  expect(result.status === "disclosed" ? result.manifests[0]?.provides : undefined).toEqual([item]);
});

it("refuses an unknown role, an unknown command, a role filled twice or an extra key", async () => {
  for (const provides of [
    [{ ...item, role: "mail" }],
    [{ ...item, command: "missing" }],
    [item, item],
    [{ ...item, hint: "x" }],
    "goal-control",
  ]) {
    expect((await disclose(provides)).status).not.toBe("disclosed");
  }
});

it("accepts the goal, memory and plan roles for commands the manifest declares", async () => {
  const roles = ["goal-control", "memory-store", "plan-view"];
  const result = await disclose(roles.map((role) => ({ role, command: "undo-hunk" })));
  expect(result.status === "disclosed" ? result.manifests[0]?.provides : undefined).toEqual(
    roles.map((role) => ({ role, command: "undo-hunk" })),
  );
});
