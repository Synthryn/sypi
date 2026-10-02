import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import type {
  PluginManifest,
  PluginManifestIdentity,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import { readPluginManifestImpact, type PluginManifestQualificationInput } from "./manifest.ts";

function identity(id: string, digest = "a"): PluginManifestIdentity {
  return {
    origin: "https://plugins.example",
    id,
    version: "1.0.0",
    digest: `sha256:${digest.repeat(64)}`,
  };
}

function manifest(
  id: string,
  dependencies: readonly PluginManifestIdentity[] = [],
  options: {
    contextBytes?: PluginManifest["impact"]["contextBytes"];
    tokens?: PluginManifest["impact"]["tokens"];
  } = {},
): PluginManifest {
  return {
    manifestVersion: 1,
    identity: identity(id),
    hostProtocol: "^1.0.0",
    platforms: ["darwin-arm64"],
    dependencies,
    entry: { kind: "declarative" },
    runtimes: [],
    commands: [],
    tools: [],
    hooks: [],
    ui: { portable: true, surfaces: [] },
    state: { schema: 1, concurrentGenerationWrites: false },
    requestedCapabilities: [],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [],
      modelCalls: { beforeInvocation: "none", afterInvocation: "workflow-dependent" },
      contextBytes: options.contextBytes ?? { status: "unknown" },
      tokens: options.tokens ?? { status: "unknown" },
    },
  };
}

async function writeManifests(
  root: string,
  files: readonly { readonly path: string; readonly value: PluginManifest | string }[],
): Promise<void> {
  for (const file of files) {
    const path = join(root, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof file.value === "string" ? file.value : JSON.stringify(file.value));
  }
}

function read(
  root: string,
  manifestPaths: readonly string[],
  requested: readonly PluginManifestIdentity[],
  qualification?: PluginManifestQualificationInput,
) {
  return readPluginManifestImpact({
    rootDirectory: root,
    manifestPaths,
    requested,
    ...(qualification === undefined ? {} : { qualification }),
  });
}

it("private manifests disclose pinned dependency impact without executing code", async () => {
  const root = await mkdtemp(join(tmpdir(), "sypi-private-manifests-"));
  try {
    const sentinel = join(root, "entry-ran");
    const processEntry = join(root, "entry.mjs");
    await writeFile(
      processEntry,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(sentinel)}, "ran");`,
    );

    const shared = manifest("shared");
    const left = manifest("left", [shared.identity], {
      contextBytes: { status: "estimated", value: 12 },
      tokens: { status: "estimated", value: 3 },
    });
    const right = manifest("right", [shared.identity], {
      contextBytes: { status: "measured", value: 100 },
      tokens: { status: "measured", value: 7 },
    });
    const rootManifest: PluginManifest = {
      ...manifest("root", [left.identity, right.identity, shared.identity], {
        contextBytes: { status: "estimated", value: 5 },
        tokens: { status: "estimated", value: 2 },
      }),
      entry: { kind: "process", command: process.execPath, args: [processEntry] },
      runtimes: [{ kind: "node", range: "22.x", managed: true }],
      commands: [{ id: "start", name: "start", description: "Start the declared process" }],
      impact: {
        ...manifest("root").impact,
        contextBytes: { status: "estimated", value: 5 },
        tokens: { status: "estimated", value: 2 },
      },
    };

    await writeManifests(root, [
      { path: "metadata/shared.json", value: `${JSON.stringify(shared)}\n` },
      { path: "metadata/left.json", value: left },
      { path: "metadata/right.json", value: right },
      { path: "metadata/root.json", value: rootManifest },
    ]);

    const manifestPaths = [
      "metadata/shared.json",
      "metadata/left.json",
      "metadata/right.json",
      "metadata/root.json",
    ];
    const unqualified = await read(root, manifestPaths, [rootManifest.identity]);
    expect(unqualified.status).toBe("disclosed");
    if (unqualified.status !== "disclosed")
      throw new Error(`disclosure rejected: ${unqualified.reason}`);
    expect(unqualified.qualification).toEqual({
      status: "unqualified",
      missing: ["hostProtocol", "platform", "runtime:node"],
    });
    expect(
      unqualified.impact.plugins.filter(({ identity: item }) => item.id === "shared"),
    ).toHaveLength(1);
    expect(
      unqualified.manifests.find(({ identity: item }) => item.id === "right")?.impact.contextBytes,
    ).toEqual({ status: "measured", value: 100 });
    expect(unqualified.impact.contextBytes).toEqual({
      completeness: "incomplete",
      measuredSubtotal: 0,
      estimatedSubtotal: 117,
      unknownPlugins: [
        {
          namespace: shared.identity.origin,
          id: shared.identity.id,
          version: shared.identity.version,
          digest: shared.identity.digest,
        },
      ],
    });
    expect(unqualified.impact.tokens).toEqual({
      completeness: "incomplete",
      measuredSubtotal: 0,
      estimatedSubtotal: 12,
      unknownPlugins: [
        {
          namespace: shared.identity.origin,
          id: shared.identity.id,
          version: shared.identity.version,
          digest: shared.identity.digest,
        },
      ],
    });
    expect(unqualified.manifests.map(({ identity: item }) => item.id)).toEqual([
      "left",
      "right",
      "root",
      "shared",
    ]);
    expect(unqualified.manifests.find(({ identity: item }) => item.id === "root")?.entry).toEqual(
      rootManifest.entry,
    );
    expect(Object.isFrozen(unqualified.manifests)).toBe(true);
    expect(Object.isFrozen(unqualified.manifests[0]?.identity)).toBe(true);
    expect(existsSync(sentinel)).toBe(false);

    const qualified = await read(root, manifestPaths, [rootManifest.identity], {
      hostProtocol: "1.0.0",
      platform: "darwin-arm64",
      runtimes: { node: "22.23.2" },
    });
    expect(qualified.status).toBe("disclosed");
    if (qualified.status !== "disclosed")
      throw new Error(`disclosure rejected: ${qualified.reason}`);
    expect(qualified.qualification).toEqual({ status: "matched-supplied-inputs" });

    expect(await read(root, ["../outside.json"], [rootManifest.identity])).toEqual({
      status: "rejected",
      reason: "unsafe-path",
    });

    expect(
      await read(root, manifestPaths, [rootManifest.identity], {
        hostProtocol: "2.0.0",
        platform: "darwin-arm64",
        runtimes: { node: "22.23.2" },
      }),
    ).toEqual({ status: "rejected", reason: "unsupported-host-compatibility" });
    expect(
      await read(root, manifestPaths, [rootManifest.identity], {
        hostProtocol: "1.0.0",
        platform: "linux-x64",
        runtimes: { node: "22.23.2" },
      }),
    ).toEqual({ status: "rejected", reason: "unsupported-platform" });
    expect(
      await read(root, manifestPaths, [rootManifest.identity], {
        hostProtocol: "1.0.0",
        platform: "darwin-arm64",
        runtimes: { node: "24.0.0" },
      }),
    ).toEqual({ status: "rejected", reason: "unsupported-runtime" });

    const mismatchedRoot = manifest("root", [identity("shared", "b")]);
    await writeManifests(root, [{ path: "metadata/mismatch.json", value: mismatchedRoot }]);
    expect(
      await read(
        root,
        ["metadata/shared.json", "metadata/mismatch.json"],
        [mismatchedRoot.identity],
      ),
    ).toEqual({ status: "rejected", reason: "identity-mismatch" });

    await writeManifests(root, [
      {
        path: "metadata/unknown-authority.json",
        value: JSON.stringify({ ...shared, grants: ["model.request"] }),
      },
    ]);
    expect(await read(root, ["metadata/unknown-authority.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "invalid-metadata",
    });

    await writeManifests(root, [
      {
        path: "metadata/duplicate-key.json",
        value: JSON.stringify(shared).replace(
          '"manifestVersion":1',
          '"manifestVersion":1,"manifestVersion":1',
        ),
      },
    ]);
    expect(await read(root, ["metadata/duplicate-key.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "invalid-metadata",
    });

    const unsupported = { ...shared, manifestVersion: 2 };
    await writeManifests(root, [
      { path: "metadata/unsupported.json", value: JSON.stringify(unsupported) },
    ]);
    expect(await read(root, ["metadata/unsupported.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "unsupported-manifest-version",
    });

    const cycleA = manifest("cycle-a", [identity("cycle-b")]);
    const cycleB = manifest("cycle-b", [identity("cycle-a")]);
    await writeManifests(root, [
      { path: "metadata/cycle-a.json", value: cycleA },
      { path: "metadata/cycle-b.json", value: cycleB },
    ]);
    expect(
      await read(root, ["metadata/cycle-a.json", "metadata/cycle-b.json"], [cycleA.identity]),
    ).toEqual({ status: "rejected", reason: "dependency-cycle" });

    const duplicateCommand = {
      ...shared,
      commands: [
        { id: "run", name: "first", description: "First declaration" },
        { id: "run", name: "second", description: "Duplicate declaration" },
      ],
    } satisfies PluginManifest;
    await writeManifests(root, [
      { path: "metadata/duplicate-command.json", value: duplicateCommand },
    ]);
    expect(await read(root, ["metadata/duplicate-command.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "duplicate-command-id",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
