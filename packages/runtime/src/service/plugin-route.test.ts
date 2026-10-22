import { realpathSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { openJournal } from "../storage/journal.ts";
import { PluginGenerationRegistry } from "../plugins/generations.ts";
import { ProcessPluginHost } from "../plugins/process-host.ts";
import { PluginHostReservationModel } from "../plugins/host-state.ts";
import { ContributionRegistry } from "../plugins/contribution-registry.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
} from "../plugins/effects.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";

it("generation one callbacks retain their lease while generation two owns new admissions", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-route-generations-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(root, "journal.sqlite"));
  const generations = new PluginGenerationRegistry();
  const first = { revision: "one", packages: [] };
  generations.commit(first, [], () => first);
  const profiles = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile",
        {
          status: "available",
          definition: {
            id: "profile",
            displayName: "Profile",
            revision: "saved:1",
            sections: {},
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    profiles,
    journal,
    generations,
    policy: { grants: [] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: async () => false,
      isRevokedNow: () => false,
    },
  });
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const input = (submissionId: string) => ({
    scope: { identity, clientId: "client", submissionId },
    profileId: "profile",
    message: { text: submissionId },
  });
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const registry = new ContributionRegistry("generations", mode);
  const instance = {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "profile",
    configRevision: "config",
    generation: "one",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "route",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const handler = { id: "control", inputContract: "json-v1", outputContract: "json-v1" };
  const command = {
    kind: "command" as const,
    contributionId: "control",
    name: "control",
    description: "Control",
    handler,
    placement: { surface: "command-palette" as const, position: 0 },
  };
  const scope = {
    ...identity,
    profileId: "profile",
    configRevision: "config",
    generation: "one",
    runId: "run",
    operationId: "operation",
  };
  let entered!: () => void;
  // ES2022 does not expose Promise.withResolvers.
  const callbackEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const effects: EffectOccurrenceInput[] = [];
  const state = new PrivateEffectState(join(root, "private"), workspace);
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "state.read": {
        capMs: 10000,
        async prepare(effect, context) {
          const slot = await state.prepare(effect, context);
          return {
            async dispatch() {
              const value = await slot.dispatch();
              effects.push(context.occurrence);
              entered();
              return value;
            },
            release: () => slot.release(),
          };
        },
      },
    },
    undefined,
    mode,
  );
  const capture = (deadline: number): EffectOccurrenceInput => ({
    instance,
    deadline,
    operationId: scope.operationId,
    runId: scope.runId,
    purpose: "invocation",
    permissionMode: "declared",
    requestedCapabilities: ["state.read"],
    permissionCeiling: ["state.read"],
    admittedConfig: { original: true },
    registryLease: "original",
  });
  let host: ProcessPluginHost | undefined;
  const leases: { release(): void }[] = [];
  try {
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(
          new URL("../../../../tests/fixtures/protocol-peer/live-peer.mjs", import.meta.url),
        ),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify([command]),
        JSON.stringify(mode),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      effects: ledger,
      generations,
      contributionMode: mode,
      contributions: {
        registry,
        reviewed: [command],
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (_scope, deadline) => capture(deadline),
      captureObservation: (_params, deadline) => ({ ...capture(deadline), purpose: "observation" }),
    });
    await host.ready;
    await host.invoke("barrier", scope, handler, "barrier");
    const pendingAdmission = runtime.submit(input("old"));
    expect(generations.drainStatus("one").references["queued-work"]).toBe(1);
    const second = { revision: "two", packages: [] };
    generations.commit(second, [], () => second);
    const old = await pendingAdmission;
    expect(old.status).toBe("admitted");
    if (old.status !== "admitted") throw new Error("old admission refused");
    if (old.admission.generationLease) leases.push(old.admission.generationLease);
    expect(old.execution.generation).toBe("one");
    const observation = host.observe({
      instanceId: instance.instanceId,
      observationId: "held",
      subscriptionId: "subscription",
      streamId: "stream",
      sequence: "1",
      handler,
      remainingMs: 10000,
      origin: { profileId: "profile", configRevision: "config", submissionId: "old" },
      event: {
        phase: "run.settled",
        context: { kind: "operation", scope },
        eventId: "settled",
        revision: "1",
        outcome: "completed",
        relatedId: "hold",
        subject: { kind: "none" },
      },
    });
    await callbackEntered;
    expect(generations.drainStatus("one").references["callback"]).toBeGreaterThan(0);
    expect(() => generations.retire("one")).toThrow("generation not drained");
    const fresh = await runtime.submit(input("new"));
    if (fresh.status !== "admitted") throw new Error("new admission refused");
    if (fresh.admission.generationLease) leases.push(fresh.admission.generationLease);
    expect(fresh.execution.generation).toBe("two");
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      instance: { generation: "one" },
      admittedConfig: { original: true },
    });
    await host.invoke("release", scope, handler, "release");
    expect((await observation).status).toBe("observed");
    expect(generations.drainStatus("one").references["callback"]).toBe(0);
    old.admission.generationLease?.release();
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; peer stderr: ${result?.stderr.toString()}`,
      { cause: error },
    );
  } finally {
    for (const lease of leases) lease.release();
    const cleanup = host ? (await host.shutdown("failed")).cleanup.status : "not_started";
    expect(["complete", "not_started"]).toContain(cleanup);
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
  expect(generations.drainStatus("one").drained).toBe(true);
  expect(generations.drainStatus("two").drained).toBe(true);
});
