import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../packages/protocol/src/event-contract.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";

interface CatalogEntry {
  readonly id: string;
  readonly origin: string;
  readonly version: string;
  readonly artifactSha256: string;
}
// JSON.parse is `any`; the annotation documents this fixture file's shape without an assertion.
const catalogFile: { packages: CatalogEntry[] } = JSON.parse(
  readFileSync(resolve("catalog", "packages.json"), "utf8"),
);
const catalog = catalogFile.packages;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(?:ts|tsx|mjs|js)$/u.test(name) && !/(?:^|\/)node_modules\//u.test(name))
    .filter((name) => !/\.(?:test|native-test)\.[a-z]+$/u.test(name))
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile());
}

it(
  "every official package is independently installable and absent from the core closure",
  { timeout: 30_000 },
  () => {
    expect(catalog.length).toBeGreaterThan(0);
    const core = [
      ...sourceFiles(resolve("packages")),
      ...sourceFiles(resolve("apps", "sypi", "src")),
    ].map((path) => [path, readFileSync(path, "utf8")] as const);
    const ids = catalog.map(({ id }) => id);
    for (const entry of catalog) {
      const manifest: {
        identity: { origin: string; id: string; version: string };
        dependencies: unknown[];
      } = JSON.parse(readFileSync(resolve("plugins", entry.id, "sypi-plugin.json"), "utf8"));
      expect(manifest.identity).toMatchObject({
        origin: entry.origin,
        id: entry.id,
        version: entry.version,
      });
      // No package depends on another: any subset of the families installs on its own.
      expect(manifest.dependencies).toEqual([]);
      const sources = sourceFiles(resolve("plugins", entry.id));
      const others = ids.filter((id) => id !== entry.id);
      expect(others.length).toBeGreaterThan(0);
      expect(sources.length).toBeGreaterThan(0);
      for (const other of others)
        for (const path of sources)
          expect(readFileSync(path, "utf8"), path).not.toMatch(
            new RegExp(`plugins/${other}/|sypi-${other}\\b`, "u"),
          );
      // The core imports and names no optional package, with one known exception: the runtime
      // passes the code-intelligence config file to that package's process (a name-keyed env
      // injection, no package code). It is pinned here so any further coupling fails.
      const coupled = core
        .filter(([, text]) =>
          new RegExp(`from\\s+["'][^"']*plugins/${entry.id}/|local:sypi-${entry.id}\\b`, "u").test(
            text,
          ),
        )
        .map(([path]) => path.slice(resolve(".").length + 1));
      expect(coupled).toEqual(
        entry.id === "code-intelligence" ? ["packages/runtime/src/plugins/runtime.ts"] : [],
      );
      const artifact = resolve(".cache", "catalog", `sypi-${entry.id}-${entry.version}.tgz`);
      expect(`sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`).toBe(
        entry.artifactSha256,
      );
    }
  },
);

it(
  "one selected capability remains independently removable",
  { timeout: 30_000 },
  async () => {
    const root = realpathSync(
      mkdtempSync(join(realpathSync(tmpdir()), "sypi-composition-family-")),
    );
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    expect(
      store.create(
        {
          id: "family",
          displayName: "family",
          revision: "initial",
          sections: {
            authReferences: { local: { credentialReference: "account", modelReference: "model" } },
          },
        },
        [],
      ),
    ).toEqual([]);
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Offline composition family",
        credentialReference: "account",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async () => {
          throw new Error("Installing and removing packages must not call the provider");
        },
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(client);
    const plugins = createPluginClient(client, portableContributionMode);
    let attachments = 0;
    const commandNames = async () => {
      const attachmentId = `family-${++attachments}`;
      const opened = await peer.openWorkspace();
      const replay = replayEventProjection(opened.snapshotFrame, []);
      if (replay.status !== "applied") throw new Error("Invalid composition session snapshot");
      const detach = await plugins.subscribeContributions(
        { attachmentId, identity: replay.projection.identity, afterCursor: "0" },
        () => {},
        (error) => {
          throw error;
        },
      );
      try {
        const { snapshot } = await plugins.contributionSnapshot(attachmentId);
        return snapshot.records
          .filter(({ descriptor }) => descriptor.kind === "command")
          .map(({ descriptor }) => (descriptor.kind === "command" ? descriptor.name : ""))
          .toSorted();
      } finally {
        await detach();
      }
    };
    try {
      await peer.openWorkspace();
      await peer.selectProfile("family");
      expect(await commandNames()).toEqual([]);
      const entries = new Map(catalog.map((entry) => [entry.id, entry]));
      const review = async (id: string) => {
        const entry = entries.get(id);
        if (!entry) throw new Error(`Unknown catalog package ${id}`);
        return plugins.reviewPlugin(
          resolve(".cache", "catalog", `sypi-${id}-${entry.version}.tgz`),
          entry.artifactSha256,
        );
      };
      const installedIds = async () =>
        (await plugins.listPlugins()).packages.map(({ binding }) => binding.manifest.identity.id);
      // A coding selection (plan, delegate) plus general-purpose families (goal, memory).
      const selection = ["goal", "memory", "plan", "subagents"];
      for (const id of selection) await plugins.approvePlugin((await review(id)).reviewId);
      expect((await installedIds()).toSorted()).toEqual(selection);
      expect(await commandNames()).toEqual(
        expect.arrayContaining(["delegate", "goal", "plan", "review"]),
      );

      // The profile instance limit itself is proven in plugin-management.test.ts.
      const commandsBefore = await commandNames();
      const removal = await plugins.removePlugin("local:sypi-plan", "plan", "drain", true);
      expect(removal).toMatchObject({ status: "removed", remaining: [] });
      const rest = await plugins.listPlugins();
      expect(rest.packages.map(({ binding }) => binding.manifest.identity.id).toSorted()).toEqual([
        "goal",
        "memory",
        "subagents",
      ]);
      expect(rest.packages.every(({ state }) => state === "active")).toBe(true);
      // Only the removed family's commands disappear; unrelated families keep working.
      expect(await commandNames()).toEqual(
        commandsBefore.filter((name) => name !== "plan" && name !== "review"),
      );
      // Removal leaves capacity for another package to install.
      await plugins.approvePlugin((await review("reducer")).reviewId);
      expect((await installedIds()).toSorted()).toEqual(["goal", "memory", "reducer", "subagents"]);
    } finally {
      await client.close();
      await app.waitForActiveDispatches();
      await app.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);
