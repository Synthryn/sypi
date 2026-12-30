import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import assert from "node:assert/strict";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { PluginHostInstance } from "../../packages/protocol/src/plugin-host-contract.ts";
import type { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { createPluginRuntime } from "../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../packages/runtime/src/service/plugin-management.ts";
import type { PluginCommandDispatcher } from "../../packages/runtime/src/plugins/dispatch.ts";
import type { PluginConsentTarget } from "../../packages/runtime/src/plugins/dispatch-effects.ts";
import type { PluginPresentationBackend } from "../../packages/runtime/src/plugins/dispatch-presentation.ts";
import type { PluginEventPublisher } from "../../packages/runtime/src/plugins/hooks.ts";
import type { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";
import type { PackageResources } from "../../packages/runtime/src/plugins/process-resources.ts";
import type { EffectCapability } from "../../packages/runtime/src/plugins/effects.ts";
import { openJournal, type QueueJournal } from "../../packages/runtime/src/storage/journal.ts";
import type { GrantStore } from "../../packages/runtime/src/permissions/grants.ts";
import {
  createGrantService,
  type GrantService,
} from "../../packages/runtime/src/service/grants.ts";
import type { RuntimeCatalogEntry } from "../../packages/runtime/src/provisioning/catalog.ts";
import type { RuntimeProvisioner } from "../../packages/runtime/src/provisioning/provision.ts";
import { hostPlatform, makePluginFixtureWritable } from "./plugin-activation.ts";

export async function managedFixture(
  check: (fixture: {
    management: PrivatePluginManagement;
    runtime: {
      dispatcher: PluginCommandDispatcher;
      events: PluginEventPublisher;
      generations: PluginGenerationRegistry;
      permissions(scope: {
        profileId: string;
        workspaceIdentity?: string;
      }): readonly EffectCapability[];
      contributions: { presentation: PluginPresentationBackend };
      close(): Promise<void>;
      refresh(options?: { retainUnchangedHosts?: boolean }): Promise<void>;
      restart(origin: string, id: string): Promise<void>;
      resources(): Promise<readonly PackageResources[]>;
      hostsOf(
        workspaceIdentity: string,
      ): readonly { host: ProcessPluginHost; instance: PluginHostInstance; confined: boolean }[];
      releaseFolder(workspaceIdentity: string): Promise<void>;
      folderPermission(
        origin: string,
        id: string,
        folderIdentity: string,
        profileId: string,
      ): { folder: string; refused: boolean } | undefined;
    };
    journal: QueueJournal & { grants: GrantStore };
    consent: GrantService;
    consentRequests: { target: PluginConsentTarget; settle(allowed: boolean): void }[];
    workspace: string;
    stateDirectory: string;
    inadmissibleProfiles: Set<string>;
    hosting: { only?: ReadonlySet<string>; folder?: string };
    profiles: {
      profileId: string;
      configRevision: string;
      config: {};
      permissions?: "state.read"[];
      packages: { origin: string; packageId: string; enabled: boolean }[];
    }[];
    artifactPath: string;
    sha256: string;
    replacement(
      this: void,
      packageId?: string,
      state?: PluginManifest["state"],
      version?: string,
      overrides?: Partial<PluginManifest>,
    ): { artifactPath: string; sha256: string };
  }) => Promise<void>,
  inheritProfile = false,
  lifecycleObservers = false,
  consentEffects = false,
  modelTools = false,
  profileEnablement = false,
  retainedInteraction = false,
  sidebarModules = false,
  provisioning?: { provisioner: RuntimeProvisioner; catalog: readonly RuntimeCatalogEntry[] },
  runtimeOptions: {
    idleStopMinutes?: () => number;
    holdsHost?: (instanceId: string) => boolean;
    build?: string;
    folders?: () => readonly { identity: string; root: string }[];
    activationWaitMs?: number;
  } = {},
  /** Further contributions the fixture plugin declares, with the hooks its manifest lists. */
  extra: {
    contributions?: readonly ContributionDescriptor[];
    hooks?: NonNullable<PluginManifest["hooks"]>;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-management-")));
  const workspace = join(root, "workspace");
  const source = join(root, "source");
  mkdirSync(workspace);
  mkdirSync(source);
  const command: ContributionDescriptor = {
    kind: "command",
    contributionId: "status",
    name: "status",
    description: "Status",
    placement: { surface: "command-palette", position: 0 },
    handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
  };
  const contributions: ContributionDescriptor[] = [
    command,
    {
      kind: "view",
      contributionId: "status-view",
      viewId: "status",
      placement: { surface: "session-panel", position: 0 },
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: "Status" },
      root: { kind: "text", nodeId: "status", text: "Status" },
      actionHandler: null,
    },
    {
      kind: "observer",
      contributionId: "settled",
      phase: "run.settled",
      handler: { id: "settled", inputContract: "observer-v1", outputContract: "observed-v1" },
    },
  ];
  if (sidebarModules)
    contributions.push(
      {
        kind: "component",
        contributionId: "sidebar-body",
        placement: { slot: "left", position: 0 },
        requiredInteractions: ["text"],
        fallback: { kind: "text", text: "Sidebar unavailable" },
        root: { kind: "text", nodeId: "sidebar-body", text: "Installed sidebar body" },
      },
      {
        kind: "layout",
        contributionId: "sidebar",
        placement: { slot: "left", position: 0 },
        style: { direction: "column", gap: 0 },
        components: ["sidebar-body"],
        fallback: { kind: "text", text: "Sidebar unavailable" },
      },
    );
  const loop: Extract<ContributionDescriptor, { kind: "loop" }> = {
    kind: "loop",
    contributionId: "retained-loop",
    label: "Retained loop",
    inputContract: "turn.loop.input.v1",
    outputContract: "turn.loop.output.v1",
    handler: {
      id: "retained-loop",
      inputContract: "turn.loop.input.v1",
      outputContract: "turn.loop.output.v1",
    },
  };
  if (retainedInteraction) {
    contributions.push(loop);
    contributions[1] = {
      kind: "view",
      contributionId: "status-view",
      viewId: "status",
      placement: { surface: "session-panel", position: 0 },
      requiredInteractions: ["button"],
      fallback: { kind: "text", text: "Continue" },
      root: { kind: "button", nodeId: "continue", label: "Continue" },
      actionHandler: { id: "continue", inputContract: "json-v1", outputContract: "json-v1" },
    };
  }
  const tool: Extract<ContributionDescriptor, { kind: "tool" }> = {
    kind: "tool",
    contributionId: "inspect",
    description: "Inspect",
    handler: { id: "inspect", inputContract: "inspect-input", outputContract: "inspect-output" },
    inputSchemaRevision: "inspect-input",
    outputSchemaRevision: "inspect-output",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: {
      type: "object",
      properties: { marker: { type: "string" } },
      required: ["marker"],
      additionalProperties: false,
    },
    consent: { family: "plugin", capability: "tool.invoke" },
  };
  if (modelTools) contributions.push(tool);
  if (consentEffects)
    contributions.push({
      kind: "observer",
      contributionId: "configuration",
      phase: "config.changed",
      handler: { id: "configuration", inputContract: "observer-v1", outputContract: "observed-v1" },
    });
  if (lifecycleObservers)
    for (const phase of ["plugin.activated", "plugin.deactivated"] as const)
      contributions.push({
        kind: "observer",
        contributionId: phase,
        phase,
        handler: { id: phase, inputContract: "observer-v1", outputContract: "observed-v1" },
      });
  contributions.push(...(extra.contributions ?? []));
  const manifest = JSON.parse(
    readFileSync(new URL("../../plugins/notifications/sypi-plugin.json", import.meta.url), "utf8"),
  ) as PluginManifest;
  const reviewed: PluginManifest = {
    ...manifest,
    platforms: [hostPlatform],
    ...(inheritProfile
      ? { permissionMode: "inherit-profile" as const, requestedCapabilities: [] }
      : {}),
    identity: { ...manifest.identity, origin: "fixture", id: "managed" },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify(contributions),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: [{ id: "status", name: "status", description: "Status" }],
    ...(modelTools ? { tools: [tool] } : {}),
    ...(retainedInteraction ? { loops: [loop] } : {}),
    ...(sidebarModules
      ? {
          ui: {
            ...manifest.ui,
            portable: true,
            layouts: contributions.filter((item) => item.kind === "layout"),
            surfaces: ["left" as const, "session-panel" as const],
          },
        }
      : {}),
    hooks: [
      ...(extra.hooks ?? []),
      { event: "run.settled", activation: "on-demand" },
      ...(consentEffects ? [{ event: "config.changed", activation: "on-demand" as const }] : []),
      ...(lifecycleObservers
        ? (["plugin.activated", "plugin.deactivated"] as const).map((event) => ({
            event,
            activation: "on-demand" as const,
          }))
        : []),
    ],
  };
  writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(reviewed));
  writeFileSync(
    join(source, "peer.mjs"),
    readFileSync(new URL("../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
  );
  const artifactPath = join(root, "managed.tgz");
  createSync({ cwd: source, gzip: true, file: artifactPath }, ["plugin-manifest.json", "peer.mjs"]);
  const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const journal = await openJournal(join(root, "state", "journal.sqlite"));
  const profiles = [
    {
      profileId: "profile",
      configRevision: "config",
      config: {},
      packages: [{ origin: "fixture", packageId: "managed", enabled: true }],
    },
    {
      profileId: "other",
      configRevision: "other-config",
      config: {},
      packages: [{ origin: "fixture", packageId: "managed", enabled: true }],
    },
  ];
  const inadmissibleProfiles = new Set<string>();
  /**
   * When set, only these profiles get plugin hosts (the runtime hosts the profiles in use), and only
   * in `folder`: the one folder whose windows show them.
   */
  const hosting: { only?: ReadonlySet<string>; folder?: string } = {};
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const consentRequests: { target: PluginConsentTarget; settle(allowed: boolean): void }[] = [];
  const runtime = createPluginRuntime({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    ...(provisioning ? { managedRuntimes: provisioning.provisioner } : {}),
    runtimeId: "runtime",
    grants: journal.grants,
    consent: {
      enforcement: consent.enforcement,
      request: (target) => new Promise((settle) => consentRequests.push({ target, settle })),
    },
    ...runtimeOptions,
    hosted: (folder, profileId) =>
      (hosting.folder ?? folder) === folder && (hosting.only?.has(profileId) ?? true),
    profiles: () => profiles.filter(({ profileId }) => !inadmissibleProfiles.has(profileId)),
    purgeProfiles: () => profiles.map(({ profileId }) => profileId),
    ...(profileEnablement
      ? {
          enableProfile: (
            profileId: string,
            origin: string,
            packageId: string,
            captureRestore: (restore: () => void) => void,
          ) => {
            const profile = profiles.find((item) => item.profileId === profileId);
            if (!profile) throw new Error("profile missing");
            const previous = profile.packages;
            captureRestore(() => {
              profile.packages = previous;
            });
            profile.packages = [
              ...previous.filter((item) => item.origin !== origin || item.packageId !== packageId),
              { origin, packageId, enabled: true },
            ];
          },
        }
      : {}),
    activate() {},
  });
  const management = new PrivatePluginManagement({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    host: runtime.host,
    ...(provisioning
      ? { provisioner: provisioning.provisioner, runtimeCatalog: provisioning.catalog }
      : {}),
  });
  try {
    await check({
      management,
      runtime,
      journal,
      consent,
      consentRequests,
      workspace,
      stateDirectory: join(root, "state"),
      profiles,
      inadmissibleProfiles,
      hosting,
      artifactPath,
      sha256,
      replacement(
        packageId = "managed",
        state = reviewed.state,
        version = "0.1.1",
        overrides: Partial<PluginManifest> = {},
      ) {
        writeFileSync(
          join(source, "plugin-manifest.json"),
          JSON.stringify({
            ...reviewed,
            ...overrides,
            state,
            identity: { ...reviewed.identity, id: packageId, version },
          }),
        );
        const next = join(root, `${packageId}-replacement.tgz`);
        createSync({ cwd: source, gzip: true, file: next }, ["plugin-manifest.json", "peer.mjs"]);
        return {
          artifactPath: next,
          sha256: `sha256:${createHash("sha256").update(readFileSync(next)).digest("hex")}`,
        };
      },
    });
  } finally {
    try {
      await runtime.close();
    } finally {
      await journal.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    }
  }
}
export async function commandBarrier(dispatcher: PluginCommandDispatcher) {
  const record = dispatcher
    .discover({ profileId: "profile" })
    .find(({ descriptor }) => descriptor.kind === "command");
  if (!record) throw new Error("command missing");
  const result = await dispatcher.invoke(
    { registrationId: record.registrationId, expectedRevision: record.revision },
    {},
    {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      profileId: "profile",
      configRevision: "config",
      submissionId: "barrier",
      clientId: "user",
      admittedConfig: {},
      permissionCeiling: [],
    },
  ).completed;
  assert.equal(result.status, "completed");
}
