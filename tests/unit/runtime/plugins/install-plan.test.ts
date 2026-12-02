import { realpathSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type {
  PluginManifest,
  PluginManifestIdentity,
} from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { inspectPluginInstallation } from "../../../../packages/runtime/src/plugins/install-plan.ts";

function identity(id: string): PluginManifestIdentity {
  return {
    origin: "https://plugins.example",
    id,
    version: "1.0.0",
    digest: `sha256:${"a".repeat(64)}`,
  };
}

function manifest(
  id: string,
  dependencies: readonly PluginManifestIdentity[] = [],
): PluginManifest {
  return {
    manifestVersion: 1,
    identity: identity(id),
    hostProtocol: "^1.0.0",
    platforms: ["darwin-arm64"],
    dependencies,
    entry: { kind: "process", command: "synthetic-worker", args: ["--inspect"] },
    runtimes: [{ kind: "node", range: "22.x", managed: true }],
    commands: [{ id: "inspect", name: "Inspect", description: "Inspect declarations" }],
    tools: [],
    hooks: [],
    ui: { portable: true, surfaces: [] },
    state: { schema: 1, concurrentGenerationWrites: false },
    requestedCapabilities: ["process"],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [],
      modelCalls: { beforeInvocation: "unknown", afterInvocation: "workflow-dependent" },
      contextBytes: { status: "measured", value: 3 },
      tokens: { status: "unknown" },
    },
  };
}

it("pinned installation inspection previews bind declared closure without authority", async () => {
  const root = await realpath(
    await mkdtemp(join(realpathSync(tmpdir()), "sypi-install-inspection-")),
  );
  const shared = manifest("shared");
  const left = manifest("left", [shared.identity]);
  const right = manifest("right", [shared.identity]);
  const selected = manifest("selected", [left.identity, right.identity]);
  const files = [selected, right, shared, left];
  const input = {
    rootDirectory: root,
    manifestPaths: files.map((item) => `${item.identity.id}.json`),
    requested: [selected.identity],
  };
  const save = async (value: PluginManifest) => {
    await writeFile(join(root, `${value.identity.id}.json`), JSON.stringify(value), {
      mode: 0o600,
    });
  };
  try {
    for (const file of files) await save(file);
    const first = await inspectPluginInstallation(input, []);
    expect(first.status).toBe("inspection-only");
    if (first.status !== "inspection-only")
      throw new Error("Expected permitted metadata inspection");
    expect(first.installReady).toBe(false);
    expect(first.authorizesInstallation).toBe(false);
    expect(first.dependencyScope).toBe("declared-metadata-only");
    expect(first.missing).toEqual([
      "artifact-bytes-and-digest-verification",
      "distribution-and-external-host-graph",
      "runtime-downloads-and-transitive-dependencies",
      "lifecycle-scripts-and-script-trust",
      "authenticated-user-executable-approval",
      "host-authority-and-activation",
    ]);
    expect(first.declared.manifests.map((item) => item.identity.id)).toEqual([
      "left",
      "right",
      "selected",
      "shared",
    ]);
    expect(first.declared.impact.contextBytes).toMatchObject({
      measuredSubtotal: 0,
      estimatedSubtotal: 12,
    });
    expect(first.declared.impact.tokens.unknownPlugins).toHaveLength(4);
    expect(first.declared.qualification).toEqual({
      status: "unqualified",
      missing: ["hostProtocol", "platform", "runtime:node"],
    });
    expect(first.declared.manifests[0]?.entry).toEqual(left.entry);
    expect(first.declared.manifests[0]?.runtimes).toEqual(left.runtimes);
    expect(first.declared.manifests[0]?.requestedCapabilities).toEqual(["process"]);
    expect(first.review[0]).toEqual({
      identity: left.identity,
      signature: "unsigned",
      executionTrust: "user-full-access",
      permissions: { mode: "required", capabilities: ["process"] },
      richRenderers: [],
    });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.metadataIdentity)).toBe(true);
    expect(Object.isFrozen(first.missing)).toBe(true);
    expect(Object.isFrozen(first.declared.manifests[0]?.entry)).toBe(true);
    expect(Object.isFrozen(first.declared.impact.tokens.unknownPlugins)).toBe(true);
    await expect(
      inspectPluginInstallation({ ...input, manifestPaths: input.manifestPaths.toReversed() }, []),
    ).resolves.toEqual(first);
    await save({ ...shared, entry: { kind: "process", command: "changed-worker", args: [] } });
    const changed = await inspectPluginInstallation(input, []);
    expect(changed.status).toBe("inspection-only");
    if (changed.status !== "inspection-only") throw new Error("Expected changed inspection");
    expect(changed.metadataIdentity).not.toEqual(first.metadataIdentity);
    expect(first.declared.manifests.find((item) => item.identity.id === "shared")?.entry).toEqual(
      shared.entry,
    );
    expect(changed.authorizesInstallation).toBe(false);
    const secret = "synthetic-private-value";
    await save({
      ...shared,
      entry: { kind: "process", command: "synthetic-worker", args: [secret] },
    });
    const withheld = await inspectPluginInstallation(input, [secret]);
    expect(withheld).toEqual({ status: "rejected", reason: "known-secret-bearing-metadata" });
    expect(JSON.stringify(withheld)).not.toContain(secret);
    const encodedSecret = 'synthetic-"private\nvalue';
    await save({
      ...shared,
      entry: {
        kind: "process",
        command: "synthetic-worker",
        args: [JSON.stringify({ token: encodedSecret })],
      },
    });
    const encodedWithheld = await inspectPluginInstallation(input, [encodedSecret]);
    expect(encodedWithheld).toEqual({
      status: "rejected",
      reason: "known-secret-bearing-metadata",
    });
    expect(JSON.stringify(encodedWithheld)).not.toContain(
      JSON.stringify(encodedSecret).slice(1, -1),
    );
    await save(shared);
    await expect(inspectPluginInstallation(input, [secret, encodedSecret])).resolves.toEqual(first);
    await expect(
      inspectPluginInstallation(
        { ...input, manifestPaths: input.manifestPaths.filter((path) => path !== "shared.json") },
        [],
      ),
    ).resolves.toEqual({ status: "rejected", reason: "missing-plugin" });
    await save({ ...shared, dependencies: [selected.identity] });
    await expect(inspectPluginInstallation(input, [])).resolves.toEqual({
      status: "rejected",
      reason: "dependency-cycle",
    });
    await writeFile(join(root, "shared.json"), "{ malformed");
    await expect(inspectPluginInstallation(input, [])).resolves.toEqual({
      status: "rejected",
      reason: "invalid-metadata",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("install review discloses full access, permissions, origin, digest and unsigned label", async () => {
  const root = await realpath(await mkdtemp(join(realpathSync(tmpdir()), "sypi-install-review-")));
  const selected = {
    ...manifest("reviewed"),
    requestedCapabilities: [],
    permissionMode: "inherit-profile" as const,
  };
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify(selected));
    const result = await inspectPluginInstallation(
      {
        rootDirectory: root,
        manifestPaths: ["plugin.json"],
        requested: [selected.identity],
      },
      [],
    );
    expect(result.status).toBe("inspection-only");
    if (result.status !== "inspection-only") throw new Error("Expected review");
    expect(result.review).toEqual([
      {
        identity: selected.identity,
        signature: "unsigned",
        executionTrust: "user-full-access",
        permissions: { mode: "inherit-profile" },
        richRenderers: [],
      },
    ]);
    expect(result.authorizesInstallation).toBe(false);
    expect(result.installReady).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("installation review discloses requested rich renderers before approval", async () => {
  const root = await realpath(await mkdtemp(join(realpathSync(tmpdir()), "sypi-rich-review-")));
  const plugin: PluginManifest = {
    ...manifest("rich"),
    ui: {
      portable: true,
      surfaces: ["session-panel"],
      richRenderers: ["table"],
    },
  };
  const input = {
    rootDirectory: root,
    manifestPaths: ["plugin.json"],
    requested: [plugin.identity],
  };
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify(plugin), { mode: 0o600 });
    const preview = await inspectPluginInstallation(input, []);
    expect(preview.status).toBe("inspection-only");
    if (preview.status !== "inspection-only") throw new Error("expected inspection");
    expect(preview.review[0]?.richRenderers).toEqual(["table"]);
    expect(preview.authorizesInstallation).toBe(false);
    await writeFile(
      join(root, "plugin.json"),
      JSON.stringify({
        ...plugin,
        ui: {
          ...plugin.ui,
          richRenderers: ["script"],
        },
      }),
      { mode: 0o600 },
    );
    expect(await inspectPluginInstallation(input, [])).toMatchObject({ status: "rejected" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
