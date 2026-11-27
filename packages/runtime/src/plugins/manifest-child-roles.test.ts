import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "./manifest.ts";

const identity = {
  origin: "https://plugins.example",
  id: "helpers",
  version: "1.0.0",
  digest: `sha256:${"a".repeat(64)}`,
};
const role = {
  roleId: "scout",
  label: "Scout",
  instructions: "Look around.",
  tools: ["read", "todo"],
  contributionIds: ["run"],
};
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  commands: [{ id: "run", name: "run", description: "Run" }],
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

async function disclose(childRoles: unknown) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-child-roles-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, childRoles }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("accepts suggested roles for the manifest's own contributions", async () => {
  const result = await disclose([role]);
  expect(result.status).toBe("disclosed");
  expect(result.status === "disclosed" && result.manifests[0]?.childRoles).toEqual([role]);
});

it.each([
  ["a tool the host does not offer", [{ ...role, tools: ["bash"] }]],
  ["a contribution the manifest does not declare", [{ ...role, contributionIds: ["other"] }]],
  ["no contribution", [{ ...role, contributionIds: [] }]],
  ["an extra key", [{ ...role, fileGrantIds: ["all"] }]],
  ["a duplicate role for one contribution", [role, role]],
  ["oversized instructions", [{ ...role, instructions: "x".repeat(2_049) }]],
  ["too many roles", Array.from({ length: 17 }, (_, index) => ({ ...role, roleId: `r${index}` }))],
  ["a non-array", { role }],
])("refuses %s", async (_name, childRoles) => {
  expect(await disclose(childRoles)).toEqual({ status: "rejected", reason: "invalid-metadata" });
});
