import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { t } from "tar";
import { declarations, handlers, commandHandler, observerHandler } from "../host/consumer.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../packages/runtime/src/plugins/host-state.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
} from "../../../packages/runtime/src/plugins/effects.ts";
import { createDesktopBackend } from "../../../packages/runtime/src/plugins/backends/desktop.ts";
import { PluginPresentationBackend } from "../../../packages/runtime/src/plugins/dispatch.ts";
import { ContributionRegistry } from "../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../packages/runtime/src/plugins/hooks.ts";
import { activateLocalGraph } from "../../../packages/runtime/src/plugins/activation.ts";
import { InstallReceiptStore } from "../../../packages/runtime/src/plugins/install-receipts.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { ContributionMode } from "sypi/sdk/contributions";
import type { PluginHostObserveParams, PluginHostScope } from "sypi/sdk/host";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: [
    "contribution.registry.v1",
    "contribution.portable.v1",
    "contribution.observers.v1",
    "contribution.hooks.v1",
  ],
  interactions: ["text", "group", "input", "button"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
async function fixture(
  check: (f: {
    host: ProcessPluginHost;
    scope: PluginHostScope;
    presentation: PluginPresentationBackend;
    observe(
      this: void,
      phase: "run.settled" | "approval.waiting" | "approval.resolved",
      eventId: string,
    ): Promise<unknown>;
    command(this: void, preferences?: unknown): Promise<unknown>;
    delivered(this: void): string[];
    deny(this: void, value: boolean): void;
  }) => Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notifications-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const output = join(root, "desktop.log");
  const executable = join(root, "osascript");
  writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' "$5" >> '${output}'\n`);
  chmodSync(executable, 0o700);
  const registry = new ContributionRegistry("notifications", mode);
  const generations = new PluginGenerationRegistry();
  const events = new PluginEventPublisher();
  const manifest = JSON.parse(
    readFileSync(join(packageRoot, "sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const artifactPath = join(packageRoot, "sypi-notifications-0.1.0.tgz");
  const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
  const instance = {
    runtimeId: "runtime",
    instanceId: "notifications",
    profileId: "profile",
    configRevision: "config",
    generation: "pending",
    stateNamespace: "notifications",
    package: {
      origin: manifest.identity.origin,
      id: manifest.identity.id,
      version: { major: 0, minor: 1, patch: 0 },
      digest: sha256,
    },
  };
  const store = new InstallReceiptStore({
    stateDirectory: join(root, "receipts"),
    workspaceDirectory: workspace,
  });
  const review = { manifest, sha256 };
  let directory = "";
  await activateLocalGraph(store, {
    packages: [{ artifactPath, review, approvalReceipt: store.approve(review, "test-user") }],
    requested: [manifest.identity],
    qualification: {
      hostProtocol: "1.1.0",
      platform: `${process.platform}-${process.arch}`,
      runtimes: { node: "22.23.2" },
    },
    ready: async (graph) => {
      const selected = graph.packages[0];
      if (!selected) throw new Error("Installed notification package missing");
      directory = selected.directory;
      instance.generation = graph.revision;
    },
    generations: { registry: generations, bindings: () => [{ instance, handlers, config: {} }] },
  });
  const scope = {
    runtimeId: "runtime",
    historyId: "history",
    sessionId: "session",
    profileId: "profile",
    configRevision: "config",
    generation: instance.generation,
    runId: "run",
    operationId: "operation",
  };
  const state = new PrivateEffectState(join(root, "state"), workspace);
  const presentation = new PluginPresentationBackend(registry, mode, () => true);
  let denied = false;
  const capabilities = [
    "desktop.submit",
    "presentation.publish",
    "state.read",
    "state.write",
  ] as const;
  const ledger = new PluginEffectLedger(
    {
      current: (_owner, capability) => ({
        epoch: 0,
        allowed: capability.kind !== "desktop.submit" || !denied,
      }),
    },
    {
      "state.read": state,
      "state.compare-exchange": state,
      "presentation.publish": presentation,
      "desktop.submit": createDesktopBackend({ platform: "darwin", osascriptPath: executable }),
    },
    undefined,
    mode,
  );
  const capture = (operation: PluginHostScope, deadline: number): EffectOccurrenceInput => ({
    instance,
    identity: {
      runtimeId: operation.runtimeId,
      historyId: operation.historyId,
      sessionId: operation.sessionId,
    },
    operationId: operation.operationId,
    runId: operation.runId,
    permissionMode: "declared",
    requestedCapabilities: capabilities,
    permissionCeiling: capabilities,
    deadline,
    purpose: "invocation",
    admittedConfig: {},
    registryLease: "notifications",
  });
  let host: ProcessPluginHost | undefined;
  let serial = 0;
  try {
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [join(directory, "dist/main.js")],
      cwd: directory,
      env: {
        SYPI_NOTIFICATIONS_PACKAGE: JSON.stringify(instance.package),
        SYPI_NOTIFICATIONS_REGISTRY_REVISION: registry.revision,
      },
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke", "operation.cancel-own"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: handlers.map((handler) => ({
        handler,
        validators: { input: () => true, output: () => true },
      })),
      effects: ledger,
      events,
      generations,
      contributionMode: mode,
      contributions: {
        registry,
        reviewed: declarations,
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (s, deadline) => capture(s, deadline),
      captureObservation: (p, deadline) => ({
        ...capture(p.event.context.kind === "operation" ? p.event.context.scope : scope, deadline),
        purpose: "observation",
      }),
    });
    await host.ready;
    const peer = host;
    const command = async (preferences?: unknown) =>
      peer.invoke(
        `command-${++serial}`,
        { ...scope, operationId: `command-${serial}` },
        commandHandler,
        { arguments: preferences === undefined ? {} : { preferences } },
      );
    expect(await command()).toMatchObject({ status: "completed", output: { status: "Ready" } });
    await check({
      host,
      scope,
      presentation,
      command,
      deny: (value) => {
        denied = value;
      },
      delivered: () => {
        try {
          return readFileSync(output, "utf8").trim().split("\n");
        } catch {
          return [];
        }
      },
      observe: async (phase, eventId) => {
        const params: Omit<PluginHostObserveParams, "occurrenceId"> = {
          instanceId: instance.instanceId,
          observationId: `observation-${++serial}`,
          subscriptionId: phase,
          streamId: phase,
          sequence: String(serial),
          remainingMs: 5000,
          handler: observerHandler,
          origin: {
            profileId: scope.profileId,
            configRevision: scope.configRevision,
            submissionId: "submission",
          },
          event: {
            phase,
            context: { kind: "operation", scope: { ...scope, operationId: `event-${serial}` } },
            eventId,
            revision: "1",
            outcome: phase === "run.settled" ? "completed" : "pending",
            relatedId: "approval",
            subject: { kind: "none" },
          },
        };
        return peer.observe(params);
      },
    });
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(`${String(error)}; stderr=${result?.stderr.toString()}`, { cause: error });
  } finally {
    const cleanup = host ? (await host.shutdown()).cleanup.status : "not_started";
    expect(["complete", "not_started"]).toContain(cleanup);
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}

it("installed notification consumer handles one event without model calls and suppresses duplicate or quiet delivery", async () => {
  await fixture(async ({ observe, delivered, command }) => {
    expect(await observe("run.settled", "first")).toMatchObject({ status: "observed" });
    expect(delivered()).toEqual(["Run completed"]);
    await observe("run.settled", "first");
    expect(delivered()).toHaveLength(1);
    const minute = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    await command({
      revision: "quiet",
      profileId: "profile",
      triggers: ["run.completed"],
      channels: ["native", "terminal"],
      priority: "normal",
      quietHours: { timeZone: "UTC", startMinute: minute, endMinute: (minute + 2) % 1440 },
      externalDestinationId: null,
    });
    await observe("run.settled", "quiet");
    expect(delivered()).toHaveLength(1);
  });
});
it("notification preferences persist through generic state compare exchange", async () => {
  await fixture(async ({ command }) => {
    const policy = {
      revision: "saved",
      profileId: "profile",
      triggers: ["approval.waiting"],
      channels: ["terminal"],
      priority: "low",
      quietHours: null,
      externalDestinationId: null,
    };
    expect(await command(policy)).toMatchObject({
      status: "completed",
      output: { status: "Preferences saved", policy },
    });
    expect(await command()).toMatchObject({ status: "completed", output: { policy } });
  });
});
it("denied desktop permission refuses delivery with a permitted control", async () => {
  await fixture(async ({ observe, delivered, deny, presentation }) => {
    deny(true);
    await observe("run.settled", "denied");
    expect(delivered()).toEqual([]);
    expect(JSON.stringify(presentation.snapshot())).toContain("not-authorized");
    deny(false);
    await observe("run.settled", "allowed");
    expect(delivered()).toEqual(["Run completed"]);
  });
});
it("approval waiting produces one high-priority notification and resolution clears it", async () => {
  await fixture(async ({ observe, delivered, command, presentation }) => {
    await observe("approval.waiting", "waiting");
    await observe("approval.waiting", "waiting");
    expect(delivered()).toEqual(["Approval requested"]);
    expect(JSON.stringify(presentation.snapshot())).toContain("high: Approval requested");
    expect(await command()).toMatchObject({ output: { pendingApprovals: 1 } });
    await observe("approval.resolved", "resolved");
    expect(await command()).toMatchObject({ output: { pendingApprovals: 0 } });
    expect(delivered()).toHaveLength(1);
  });
});

it("core packed archive contains no notifications code", async () => {
  const entries: string[] = [];
  await t({
    file: resolve(packageRoot, "../../.cache/package/sypi-0.5.0.tgz"),
    onReadEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries).toContain("package/dist/packages/runtime/src/main.js");
  expect(entries.filter((entry) => /(?:^|\/)notifications(?:\/|\.js$)/u.test(entry))).toEqual([]);
});
