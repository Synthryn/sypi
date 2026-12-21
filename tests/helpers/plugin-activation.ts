import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readdirSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import type {
  PluginHostInstance,
  PluginHostHandler,
} from "../../packages/protocol/src/plugin-host-contract.ts";
import type { ContributionDescriptor } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import { activateLocalGraph } from "../../packages/runtime/src/plugins/activation.ts";
import { InstallReceiptStore } from "../../packages/runtime/src/plugins/install-receipts.ts";
import { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";

/** The platform this test process runs on, as the runtime qualifies packages against it. */
export const hostPlatform = `${process.platform}-${process.arch}`;

/** Install reviewed fixture bytes through the production installer before exposing its bindings. */
export async function activatePluginFixture(
  root: string,
  instance: PluginHostInstance,
  descriptors: readonly ContributionDescriptor[],
  handlers: readonly PluginHostHandler[],
  registry = new PluginGenerationRegistry(),
) {
  const directory = join(root, `activation-${instance.instanceId}`);
  mkdirSync(directory, { mode: 0o700 });
  const manifest: PluginManifest = {
    manifestVersion: 1,
    identity: {
      origin: instance.package.origin,
      id: instance.package.id,
      version: `${instance.package.version.major}.${instance.package.version.minor}.${instance.package.version.patch}`,
      digest: `sha256:${"a".repeat(64)}`,
    },
    hostProtocol: "1.x",
    platforms: [hostPlatform],
    dependencies: [],
    entry: { kind: "declarative" },
    runtimes: [],
    commands: descriptors.flatMap((item) =>
      item.kind === "command"
        ? [{ id: item.contributionId, name: item.name, description: item.description }]
        : [],
    ),
    tools: descriptors.filter((item) => item.kind === "tool"),
    loops: descriptors.filter((item) => item.kind === "loop"),
    providers: descriptors.filter((item) => item.kind === "provider"),
    hooks: descriptors.flatMap((item) =>
      "phase" in item
        ? [
            {
              event: item.phase,
              activation: "on-demand",
              ...("includeText" in item ? { includeText: true as const } : {}),
              ...("includeResults" in item ? { includeResults: true as const } : {}),
            },
          ]
        : [],
    ),
    ui: {
      portable: true,
      ...(descriptors.some((item) => item.kind === "view" && item.rich)
        ? {
            richRenderers: ["table"] as const,
          }
        : {}),
      layouts: descriptors.filter((item) => item.kind === "layout"),
      surfaces: [
        ...new Set(
          descriptors.flatMap((item) =>
            "placement" in item
              ? ["surface" in item.placement ? item.placement.surface : item.placement.slot]
              : [],
          ),
        ),
      ],
    },
    state: { schema: 1, concurrentGenerationWrites: true },
    requestedCapabilities: [],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [],
      modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
      contextBytes: { status: "estimated", value: 0 },
      tokens: { status: "estimated", value: 0 },
    },
  };
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  const artifactPath = join(directory, "fixture.tgz");
  createSync({ cwd: directory, gzip: true, file: artifactPath, portable: true }, [
    "plugin-manifest.json",
  ]);
  const review = {
    manifest,
    sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
  };
  const store = new InstallReceiptStore({
    workspaceDirectory: directory,
    stateDirectory: join(root, `receipts-${instance.instanceId}`),
  });
  await activateLocalGraph(store, {
    packages: [{ artifactPath, review, approvalReceipt: store.approve(review, "fixture-user") }],
    requested: [manifest.identity],
    qualification: { hostProtocol: "1.1.0", platform: hostPlatform },
    ready: async (graph) => {
      Object.assign(instance, {
        generation: graph.revision,
        package: { ...instance.package, digest: review.sha256 },
      });
    },
    generations: { registry, bindings: () => [{ instance, handlers, config: {} }] },
  });
  return registry;
}

export function makePluginFixtureWritable(root: string): void {
  chmodSync(root, 0o700);
  for (const entry of readdirSync(root, { withFileTypes: true }))
    if (entry.isDirectory()) makePluginFixtureWritable(join(root, entry.name));
}

/**
 * Runs `run` with a fresh private state directory directly under the real
 * temporary directory, then removes it even when `run` throws. A runtime's
 * socket lives in its state directory, and a directory nested inside a fixture
 * overflows the socket path limit under the default macOS TMPDIR.
 */
export async function withShortStateDirectory<T>(
  prefix: string,
  run: (state: string) => Promise<T>,
): Promise<T> {
  const state = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  try {
    return await run(state);
  } finally {
    makePluginFixtureWritable(state);
    rmSync(state, { recursive: true, force: true });
  }
}
