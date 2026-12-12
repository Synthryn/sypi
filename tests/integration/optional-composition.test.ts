import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../packages/protocol/src/event-projection.ts";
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

// A relative module specifier in an import, export, side-effect import, dynamic import or require.
const relativeSpecifier = /(?:\bfrom|\bimport\s*\(?|\brequire\s*\()\s*["'](\.\.?\/[^"']*)["']/gu;

/** Source files under `directory`, without descending into installed dependencies. */
function sourceFiles(directory: string, withTests = false): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") found.push(...sourceFiles(path, withTests));
    } else if (
      entry.isFile() &&
      /\.(?:ts|tsx|mjs|js)$/u.test(entry.name) &&
      (withTests || !/\.(?:test|native-test)\.[a-z]+$/u.test(entry.name))
    )
      found.push(path);
  }
  return found;
}

// "<path under plugins>:<other package id>" a package's files may name: a journey test that
// installs the other package's packed archive, importing nothing from its source.
const CROSS_PACKAGE_JOURNEYS: ReadonlySet<string> = new Set([
  "subagents/test/application.test.ts:notifications", // a child's alert reaching the notifications command
]);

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
    // Every package a core file imports from or names by origin, read in one pass per file.
    const coreNames = new Map<string, string[]>();
    const reference = /from\s+["'][^"']*plugins\/([a-z0-9-]+)\/|local:sypi-([a-z0-9-]+)(?![\w-])/gu;
    for (const [path, text] of core)
      for (const match of text.matchAll(reference)) {
        const id = match[1] ?? match[2] ?? "";
        coreNames.set(id, [...(coreNames.get(id) ?? []), path.slice(resolve(".").length + 1)]);
      }
    for (const entry of catalog) {
      const manifest: {
        identity: { origin: string; id: string; version: string };
        dependencies: unknown[];
        clientSurfaces?: { module?: string };
      } = JSON.parse(readFileSync(resolve("plugins", entry.id, "sypi-plugin.json"), "utf8"));
      expect(manifest.identity).toMatchObject({
        origin: entry.origin,
        id: entry.id,
        version: entry.version,
      });
      // No package depends on another: any subset of the families installs on its own.
      expect(manifest.dependencies).toEqual([]);
      const sources = sourceFiles(resolve("plugins", entry.id), true);
      const others = ids.filter((id) => id !== entry.id);
      expect(others.length).toBeGreaterThan(0);
      // A package whose code is a bundled client module ships a manifest only.
      expect(
        manifest.clientSurfaces?.module !== undefined ||
          sourceFiles(resolve("plugins", entry.id)).length > 0,
      ).toBe(true);
      // Every other package a file names by folder or package name, or reaches by a relative
      // specifier that resolves into its folder. Tests count: they are not independent either.
      const names = others.join("|"); // ids are [a-z0-9-], literal in a pattern
      const foreign = new RegExp(`plugins/(${names})/|sypi-(${names})(?![\\w-])`, "gu");
      const reached: string[] = [];
      for (const path of sources) {
        const text = readFileSync(path, "utf8");
        const found = new Set(
          [...text.matchAll(foreign)].map((match) => match[1] ?? match[2] ?? ""),
        );
        for (const match of text.matchAll(relativeSpecifier)) {
          const target = resolve(dirname(path), match[1] ?? "");
          for (const id of others)
            if (target.startsWith(resolve("plugins", id) + sep)) found.add(id);
        }
        const file = path.slice(resolve("plugins").length + 1);
        for (const id of found)
          if (!CROSS_PACKAGE_JOURNEYS.has(`${file}:${id}`)) reached.push(`${file}:${id}`);
      }
      expect(reached).toEqual([]);
      // The core imports and names no optional package; the host hands packages what they declare.
      expect(coreNames.get(entry.id) ?? []).toEqual([]);
      const artifact = resolve(".cache", "catalog", `sypi-${entry.id}-${entry.version}.tgz`);
      expect(`sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`).toBe(
        entry.artifactSha256,
      );
    }
  },
);

// "<path under apps/sypi/src>:<id>" entries the scan below accepts.
// Ordinary words and the client's own ids: the literal is not a package reference.
const ORDINARY: readonly string[] = [
  "client.ts:subagents", // fixture scenario name
  "cli/table.ts:subagents", // fixture scenario name, a choice of --fixture-scenario
  "cli/uninstall-plan.ts:git", // the git executable
  "runtime/launch-args.ts:subagents", // fixture scenario name
  "runtime/fixture-scenario.ts:subagents", // fixture scenario name and the scenario's own package install, which is the point of the scenario
  "state/app-state.ts:review", // a plan phase
  "config/domains/forge-setup.ts:forgejo", // a default setting value (the person's own host kind)
  "config/domains/models.ts:browser", // an OAuth flow label
  "features/composer/harness.tsx:git", // test harness running the git binary
  "features/composer/harness.tsx:init", // git subcommand
  "testing/fixture/todos.ts:init", // the todo tool's init op in a fixture scenario
  "testing/fixture/catalog.ts:browser", // a made-up catalog offer in a capture fixture
  "features/composer/harness.tsx:review", // a fake command name
  "features/composer/sources.ts:git", // the git binary
  "features/home/workspace.ts:git", // the git binary
  "features/goal/index.tsx:goal", // the client feature's own id and slash name
  "features/memory/index.ts:memory", // the client feature's own id
  "features/notifications/channels.ts:init", // fetch RequestInit
  "features/notifications/index.tsx:notifications", // the client feature's own id
  "features/plan-mode/index.ts:plan", // the client feature's own id
  "runtime/models.ts:cloud", // a provider sign-in flow kind
  "runtime/models-peer.ts:cloud", // a provider sign-in flow kind
  "features/models/login.ts:cloud", // a provider sign-in flow kind
  "cli/login.ts:cloud", // a provider sign-in flow kind
  "features/models/login-view.tsx:cloud", // a provider sign-in flow kind
  "config/domains/settings-ui.ts:revert", // a settings-page verb
  "features/changes-review/harness.tsx:revert", // a hunk action name
  "features/changes-review/hunk-card.tsx:revert", // a hunk action name
  "features/changes-review/view.tsx:revert", // a hunk action name
  "features/plan-mode/model.ts:review", // a plan phase
  "features/profiles/editor-model.ts:export", // a preview kind
  "features/profiles/editor-reads.ts:export", // a preview kind
  "features/profiles/editor-state.ts:export", // a preview kind
  "features/profiles/transfer-view.tsx:export", // a preview kind
  "features/explorer/fixture.ts:git", // the git executable
  "features/explorer/fixture.ts:init", // git init in a test fixture
  "features/explorer/git.ts:git", // the git executable
  "features/statusline/probes.ts:git", // the git executable
  "features/statusline/sources.ts:git", // the git executable
  "features/subagents/index.ts:subagents", // the client feature's own id
  "features/todos/model.ts:init", // a todo operation
  "testing/plugin-runtime.ts:goal", // fake runtime for tests
  "testing/plugin-runtime.ts:memory", // fake runtime for tests
  "acp/mapping.ts:plan", // the ACP `plan` session update kind
  "acp/server.ts:plan", // the ACP `plan` mode id
  "acp/session-state.ts:plan", // the ACP mode id and the plan command's name, found among whichever package registers it
  "actions/action-icons.ts:database", // an icon name
  "cli/help.ts:review", // a word in a sample prompt
  "client-modules/stats/index.tsx:stats", // the bundled client half of the usage-stats module: its page id and the runtime's `stats` readback
  "config/domains/command-safety.ts:git", // prose about the git binary
  "config/domains/goal.ts:goal", // the client feature's own status segment
  "config/domains/model-roles.ts:subagents", // prose in a model-role description
  "config/domains/multiplexers.ts:panes", // a multiplexer setting key for programs in panes
  "config/domains/stats.ts:stats", // the text table of the client's stats page
  "features/cheatsheet/model.ts:panes", // a shortcut area named by the action id prefix
  "features/diagrams/engine/sequence-parse.ts:loop", // a Mermaid sequence block keyword
  "features/notifications/watch.ts:review", // a plan phase
  "features/panes/surface.tsx:panes", // the host's `panes` slot name
  "features/plan-mode/index.ts:review", // a plan phase
  "features/plan-mode/model.ts:plan", // the plan section heading
  "features/plan-mode/role.ts:plan", // the plan role of a message
  "features/plan-mode/role.ts:review", // a plan phase
  "features/profiles/editor-transfer.ts:export", // a preview kind
  "features/statusline/minimal.tsx:git", // the built-in git status segment
  "runtime/login-core.ts:cloud", // a provider sign-in flow kind
  "runtime/models-catalogue.ts:cloud", // a provider auth kind
  "runtime/readbacks.ts:stats", // a RuntimeControl readback name
  "shell/full.tsx:panes", // the host's `panes` slot name
  "shell/minimal.tsx:panes", // the host's `panes` slot name
  "slots/ids.ts:panes", // the host's `panes` slot name
  "testing/fixture/surfaces.ts:stats", // made-up package details in a capture fixture
  "testing/fixture/surfaces.ts:panes", // made-up package details in a capture fixture
];
// The one-time upgrade offer names the packages that moved out of the client; it is a migration
// record of those two moves, not a dependency, and goes when the notice is retired.
const KNOWN_COUPLINGS: readonly string[] = [
  "features/extensions/upgrade.ts:stats",
  "features/extensions/upgrade.ts:panes",
];
const LITERAL_ALLOWLIST: ReadonlySet<string> = new Set([...ORDINARY, ...KNOWN_COUPLINGS]);

it("the client names no official package id as a string literal", () => {
  const root = resolve("apps", "sypi", "src");
  const hits: string[] = [];
  for (const path of sourceFiles(root)) {
    // Comments may name anything; only code is a coupling.
    const code = readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/u.test(line))
      .join("\n");
    for (const { id } of catalog) {
      const key = `${path.slice(root.length + 1)}:${id}`;
      if (new RegExp(`(["'\`])${id}\\1`, "u").test(code) && !LITERAL_ALLOWLIST.has(key))
        hits.push(key);
    }
  }
  expect(hits).toEqual([]);
});

it("one selected capability remains independently removable", { timeout: 30_000 }, async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-composition-family-")));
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
      expect.arrayContaining(["delegate", "goal", "plan", "plan-review"]),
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
    expect(rest.packages).toHaveLength(3);
    expect(rest.packages.every(({ state }) => state === "active")).toBe(true);
    // Only the removed family's commands disappear; unrelated families keep working.
    expect(await commandNames()).toEqual(
      commandsBefore.filter((name) => name !== "plan" && name !== "plan-review"),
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
});
