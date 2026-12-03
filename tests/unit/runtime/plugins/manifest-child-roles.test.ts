import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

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

async function discloseValues(hostValues: unknown) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-host-values-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, hostValues }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("accepts declared host values from the closed list", async () => {
  const result = await discloseValues(["sshAgentSocket", "packageSettings"]);
  expect(result.status === "disclosed" && result.manifests[0]?.hostValues).toEqual([
    "sshAgentSocket",
    "packageSettings",
  ]);
});

it.each([
  ["an unknown value", ["sshPrivateKeys"]],
  ["a duplicate", ["sshAgentSocket", "sshAgentSocket"]],
  ["a non-list", "sshAgentSocket"],
])("refuses host values with %s", async (_name, hostValues) => {
  expect(await discloseValues(hostValues)).toEqual({
    status: "rejected",
    reason: "invalid-metadata",
  });
});

async function discloseWith(extra: Record<string, unknown>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-guided-setup-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, ...extra }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("accepts a known guided setup and refuses an unknown one", async () => {
  const known = await discloseWith({ guidedSetup: "git-host" });
  expect(known.status === "disclosed" && known.manifests[0]?.guidedSetup).toBe("git-host");
  const api = await discloseWith({ guidedSetup: "git-host-api" });
  expect(api.status === "disclosed" && api.manifests[0]?.guidedSetup).toBe("git-host-api");
  expect(await discloseWith({ guidedSetup: "mail" })).toEqual({
    status: "rejected",
    reason: "invalid-metadata",
  });
});
