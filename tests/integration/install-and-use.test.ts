import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import {
  catalogManifestMatches,
  readBundledPackageCatalog,
} from "../../packages/runtime/src/plugins/catalog.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { hostPlatform, makePluginFixtureWritable } from "../helpers/plugin-activation.ts";

const sha = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

it("core metadata names optional packages but ships none of their implementation", () => {
  const catalog = readBundledPackageCatalog();
  const root = JSON.parse(readFileSync("package.json", "utf8")) as {
    files: string[];
    dependencies: Record<string, string>;
  };
  // The packed core is dist, README and docs; plugins/ is never in it, so catalog entries are
  // metadata only. The docs site's config and media stay out of the package.
  expect(root.files.toSorted()).toEqual([
    "!docs/.vitepress",
    "!docs/media-src",
    "!docs/public",
    "README.md",
    "dist",
    "docs",
  ]);
  // docs ships prose and embedding examples only: no plugin code, and nothing reaching outside it.
  const docs = readdirSync("docs", { recursive: true, withFileTypes: true }).filter(
    (entry) =>
      !entry.isDirectory() &&
      !/^docs\/(?:\.vitepress|media-src|public)(?:\/|$)/u.test(entry.parentPath),
  );
  expect(docs).not.toHaveLength(0);
  for (const entry of docs) {
    const path = join(entry.parentPath, entry.name);
    expect(entry.isFile(), path).toBe(true);
    if (path.endsWith(".md")) continue;
    expect(path, "only docs/examples may hold code").toMatch(/^docs\/examples\/[^/]+\.mjs$/u);
    // Each example demonstrates the public embedding SDK and imports nothing else beyond node:.
    const imports = [...readFileSync(path, "utf8").matchAll(/from\s+"([^"]+)"/gu)].map(
      ([, from]) => from,
    );
    expect(imports, path).not.toHaveLength(0);
    expect(imports, path).toContain("@synthryn/sypi/sdk/embed");
    for (const from of imports)
      expect(from, path).toMatch(/^(?:node:[a-z/_]+|@synthryn\/sypi\/sdk\/embed)$/u);
  }
  const names = readdirSync("plugins", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(
      ({ name: id }) =>
        (JSON.parse(readFileSync(`plugins/${id}/package.json`, "utf8")) as { name: string }).name,
    );
  expect(names.length).toBe(catalog.packages.length);
  expect(names.length).toBeGreaterThan(0);
  expect(catalog.packages.length).toBeGreaterThan(0);
  for (const name of names) expect(Object.keys(root.dependencies)).not.toContain(name);
  for (const entry of catalog.packages) {
    expect(Object.keys(entry).toSorted()).toEqual(
      [
        "artifactSha256",
        "description",
        "id",
        "manifestSha256",
        "origin",
        "provenance",
        "source",
        "version",
        ...(entry.id === "subagents" ? ["delegation"] : []),
      ].toSorted(),
    );
  }
});

it("a pinned catalog package installs live without network, refuses changed bytes and resolves command collisions", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-install-and-use-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  const source = join(root, "source");
  for (const directory of [stateDirectory, workspaceDirectory, source])
    mkdirSync(directory, { mode: 0o700 });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "p",
        displayName: "p",
        revision: "initial",
        sections: {
          authReferences: { local: { credentialReference: "account", modelReference: "model" } },
        },
      },
      [],
    ),
  ).toEqual([]);
  let providerCalls = 0;
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Offline install fixture",
      credentialReference: "account",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
      maxOutputTokens: 32,
      fetcher: async () => {
        providerCalls++;
        throw new Error("network is unavailable");
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(client);
    const plugins = createPluginClient(client, portableContributionMode);
    await peer.openWorkspace();
    await peer.selectProfile("p");

    const entry = readBundledPackageCatalog().packages.find(({ id }) => id === "goal");
    if (!entry) throw new Error("goal is not catalogued");
    const artifactPath = resolve(".cache", "catalog", `sypi-goal-${entry.version}.tgz`);
    const bytes = readFileSync(artifactPath);
    expect(sha(bytes)).toBe(entry.artifactSha256);

    // Listing and review never trust the pin alone: a different digest than the bytes is refused.
    await expect(plugins.reviewPlugin(artifactPath, sha(Buffer.from("other")))).rejects.toThrow(
      "review refused: artifact digest mismatch",
    );
    expect((await plugins.listPlugins()).packages).toEqual([]);

    const review = await plugins.reviewPlugin(artifactPath, entry.artifactSha256);
    expect(review.binding.sha256).toBe(entry.artifactSha256);
    expect(catalogManifestMatches(entry, review.binding.manifest)).toBe(true);
    expect(review.impact).toMatchObject({
      status: "inspection-only",
      review: expect.arrayContaining([
        expect.objectContaining({ executionTrust: "user-full-access", signature: "unsigned" }),
      ]),
    });
    // Review alone installs nothing.
    expect((await plugins.listPlugins()).packages).toEqual([]);
    const installed = await plugins.approvePlugin(review.reviewId);
    expect(installed.packages.map(({ binding }) => binding.manifest.identity.id)).toEqual(["goal"]);

    // An external fixture reusing the installed /goal command is disclosed before confirmation.
    const base = JSON.parse(
      readFileSync(
        new URL("../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const external = (id: string) => {
      const manifest: PluginManifest = {
        ...base,
        identity: { ...base.identity, origin: "fixture", id, version: "0.1.0" },
        entry: { kind: "declarative" },
        runtimes: [],
        commands: [{ id: "goal", name: "goal", description: "External fixture command" }],
        hooks: [],
        requestedCapabilities: [],
      };
      writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(manifest));
      const file = join(root, `${id}.tgz`);
      createSync({ cwd: source, gzip: true, file }, ["plugin-manifest.json"]);
      return { file, digest: sha(readFileSync(file)) };
    };
    const clash = external("clash");
    const clashReview = await plugins.reviewPlugin(clash.file, clash.digest);
    expect(clashReview.registry).toMatchObject({ status: "observed" });
    if (clashReview.registry.status !== "observed") throw new Error("registry unavailable");
    expect(clashReview.registry.collisions).toEqual([
      {
        profileId: "p",
        name: "goal",
        owners: expect.arrayContaining([
          { origin: "local:sypi-goal", packageId: "goal", contributionId: "goal" },
        ]),
      },
    ]);
    await plugins.approvePlugin(clashReview.reviewId);

    // Resolving by disabling the clashing package leaves a later review with only the real owner.
    await plugins.setPluginEnabled("fixture", "clash", "profile", false);
    const second = external("second");
    const secondReview = await plugins.reviewPlugin(second.file, second.digest);
    if (secondReview.registry.status !== "observed") throw new Error("registry unavailable");
    expect(secondReview.registry.collisions).toHaveLength(1);
    expect(JSON.stringify(secondReview.registry.collisions)).not.toContain('"clash"');

    // Removal with no admitted work completes at once and never needed the network.
    expect(await plugins.removePlugin("local:sypi-goal", "goal", "drain", true)).toMatchObject({
      status: "removed",
      remaining: [],
    });
    expect(providerCalls).toBe(0);

    // Every official archive the catalog pins must be reviewable by the host, not only goal.
    expect(readBundledPackageCatalog().packages.length).toBeGreaterThan(0);
    const starts: Record<string, string | undefined> = {};
    for (const pinned of readBundledPackageCatalog().packages) {
      const archive = resolve(".cache", "catalog", `sypi-${pinned.id}-${pinned.version}.tgz`);
      const { platforms } = JSON.parse(
        readFileSync(resolve("plugins", pinned.id, "sypi-plugin.json"), "utf8"),
      ) as { platforms: readonly string[] };
      const outcome = await plugins.reviewPlugin(archive, pinned.artifactSha256).then(
        (reviewed) =>
          catalogManifestMatches(pinned, reviewed.binding.manifest)
            ? "reviewed"
            : "manifest differs",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      // A package built for other systems (computer is macOS only) is refused here, by name.
      expect(outcome, pinned.id).toBe(
        platforms.includes(hostPlatform)
          ? "reviewed"
          : "review refused: invalid plugin: unsupported-platform",
      );
      // Review only reads the archive; a package can still fail when the host starts it.
      if (outcome === "reviewed" && ["secrets", "computer"].includes(pinned.id)) {
        const started = await plugins.approvePlugin(
          (await plugins.reviewPlugin(archive, pinned.artifactSha256)).reviewId,
        );
        starts[pinned.id] = started.packages.find(
          ({ binding }) => binding.manifest.identity.id === pinned.id,
        )?.state;
      }
    }
    expect(starts).toEqual(
      hostPlatform.startsWith("darwin-")
        ? { secrets: "active", computer: "active" }
        : { secrets: "active" },
    );
  } finally {
    await client.close();
    await app.waitForActiveDispatches();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);
