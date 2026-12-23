import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { pluginManagementMethods } from "../../../../packages/client/src/plugins.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  applyGrantCommand,
  type AuthoritySnapshot,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const commands = (
  runtime: {
    dispatcher: {
      discover(scope: {
        profileId: string;
      }): readonly { descriptor: { kind: string }; registrationId: string; revision: string }[];
    };
  },
  id: string,
) =>
  runtime.dispatcher
    .discover({ profileId: id })
    .filter(({ descriptor }) => descriptor.kind === "command");

it("only the hosted profile runs plugin hosts; moving the selection moves them", async () => {
  await managedFixture(async ({ management, runtime, hosting, artifactPath, sha256 }) => {
    hosting.only = new Set(["profile"]);
    const started = vi.spyOn(ProcessPluginHost, "start");
    try {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      expect(commands(runtime, "profile").length).toBeGreaterThan(0);
      expect(commands(runtime, "other")).toEqual([]);
      expect(started).toHaveBeenCalledTimes(1);
      const instances = () => started.mock.calls[0]?.[0].ledger.snapshot().instances;
      expect(instances()).toBe(1);

      hosting.only = new Set(["other"]);
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(commands(runtime, "other").length).toBeGreaterThan(0);
      await eventually(() => expect(commands(runtime, "profile")).toEqual([]));
      const left = started.mock.results[0]?.value as Promise<ProcessPluginHost>;
      await (
        await left
      ).completed;
      expect(instances()).toBe(1);

      // Refreshing again with nothing changed starts nothing.
      await runtime.refresh({ retainUnchangedHosts: true });
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(started).toHaveBeenCalledTimes(2);
    } finally {
      started.mockRestore();
    }
  });
}, 30000);

it("a finished command holds no generation lease until its deadline", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    await management.approve(
      "user",
      (await management.review("user", artifactPath, sha256)).reviewId,
    );
    const record = commands(runtime, "profile")[0];
    if (!record) throw new Error("installed command missing");
    const generation = runtime.generations.current().graph.revision;
    const invoked = runtime.dispatcher.invoke(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        submissionId: "release",
        clientId: "user",
        admittedConfig: {},
        permissionCeiling: ["state.read"],
      },
    );
    expect(await invoked.completed).toMatchObject({ status: "completed" });
    expect(
      runtime.generations
        .drainStatus(generation)
        .leases.filter(({ purpose }) => purpose === "resource"),
    ).toEqual([]);
  });
}, 30000);

// A leaked host per hop shows after one; three prove a chain of copies of copies.
const HOPS = 3;

/** Resolves once every host before the newest one has retired its process. */
async function retirePrevious(started: { mock: { results: { value: unknown }[] } }) {
  const hosts = await Promise.all(
    started.mock.results.map(({ value }) => value as Promise<ProcessPluginHost>),
  );
  await Promise.all(hosts.slice(0, -1).map(({ completed }) => completed));
}

it("new sessions keep one host per package and the plugin approvals of their profile", async () => {
  await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
    await withShortStateDirectory("sypi-hosts-", async (stateDirectory) => {
      const application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: workspace,
        provider: {
          kind: "messages",
          label: "Offline model",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "fixture-model" },
          maxOutputTokens: 32,
          fetcher: vi.fn<typeof fetch>(async () => {
            throw new Error("no model transport expected");
          }),
        },
      });
      const started = vi.spyOn(ProcessPluginHost, "start");
      const subscribing = vi.spyOn(PluginEventPublisher.prototype, "subscribe");
      const retaining = vi.spyOn(ContributionRegistry.prototype, "retainMetadata");
      const releasing = vi.spyOn(ContributionRegistry.prototype, "releaseMetadata");
      // Both have 128-entry caps, so a host that leaves one behind per hop eventually refuses work.
      const held = () => ({
        subscriptions: [...new Set(subscribing.mock.contexts)].reduce<number>(
          (sum, publisher) =>
            sum + (publisher as { subscriptions: Map<string, unknown> }).subscriptions.size,
          0,
        ),
        retained:
          retaining.mock.results.filter(({ value }) => typeof value === "string").length -
          releasing.mock.results.filter(({ value }) => value === true).length,
      });
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      try {
        let sequence = 0;
        const call = async (method: string, params: ControlObject) => {
          const reply = parseRpcEnvelope(
            await connection.sendFrame(encodeRpcRequest(method, `sessions-${++sequence}`, params)),
          );
          if (reply.kind !== "response" || !("result" in reply))
            throw new Error(`private call refused: ${JSON.stringify(reply)}`);
          return reply.result as ControlObject;
        };
        const opened = await call("client.runtime.open", {});
        const original = (opened["profile"] as ControlObject)["id"] as string;
        let current = original;
        const peer = pluginManagementMethods(call);
        await peer.approvePlugin((await peer.reviewPlugin(artifactPath, sha256)).reviewId);
        const instances = () => started.mock.calls[0]?.[0].ledger.snapshot().instances;
        expect(instances()).toBe(1);
        const baseline = await eventually(() => {
          expect(held().subscriptions).toBeGreaterThan(0);
          return held();
        });
        // Each new session is a profile; every hop retires the previous profile's host.
        for (let index = 0; index < HOPS; index++) {
          const copied = (await call("client.profile.copy", {
            profileId: current,
            displayName: `session ${index}`,
          })) as { result: { status: string; profile: { id: string } } };
          expect(copied.result.status).toBe("copied");
          current = copied.result.profile.id;
          await call("client.profile.select", { profileId: current, whileIdle: true });
          // A review is answered only after the hosts have followed the switch.
          await peer.reviewPlugin(artifactPath, sha256);
          expect(started).toHaveBeenCalledTimes(index + 2);
          await retirePrevious(started);
          expect(instances()).toBe(1);
          await eventually(() => expect(held()).toEqual(baseline));
        }
        // The session at the end of the chain of copies can still use what the install approved.
        const approved = (profileId: string) => {
          const database = new DatabaseSync(join(stateDirectory, "journal.sqlite"), {
            readOnly: true,
          });
          try {
            const { grants } = applyGrantCommand(database, {
              kind: "read",
              profileId,
            }) as AuthoritySnapshot;
            return grants.filter(
              ({ family, status }) => family === "plugin" && status === "active",
            );
          } finally {
            database.close();
          }
        };
        expect(approved(original).length).toBeGreaterThan(0);
        expect(approved(current).map(({ selector }) => selector)).toEqual(
          approved(original).map(({ selector }) => selector),
        );
      } finally {
        started.mockRestore();
        subscribing.mockRestore();
        retaining.mockRestore();
        releasing.mockRestore();
        await connection.close();
        await application.close();
      }
    });
  });
}, 120000);

it("two sessions of one profile share its plugin host, and leaving one does not retire it", async () => {
  await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
    await withShortStateDirectory("sypi-hosts-", async (stateDirectory) => {
      const application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: workspace,
        provider: {
          kind: "messages",
          label: "Offline model",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "fixture-model" },
          maxOutputTokens: 32,
          fetcher: vi.fn<typeof fetch>(async () => {
            throw new Error("no model transport expected");
          }),
        },
      });
      const started = vi.spyOn(ProcessPluginHost, "start");
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      try {
        let sequence = 0;
        const call = async (method: string, params: ControlObject) => {
          const reply = parseRpcEnvelope(
            await connection.sendFrame(encodeRpcRequest(method, `shared-${++sequence}`, params)),
          );
          if (reply.kind !== "response" || !("result" in reply))
            throw new Error(`private call refused: ${JSON.stringify(reply)}`);
          return reply.result as ControlObject;
        };
        const opened = await call("client.runtime.open", {});
        const profileId = (opened["profile"] as ControlObject)["id"] as string;
        const first = (opened["session"] as ControlObject)["id"] as string;
        const peer = pluginManagementMethods(call);
        await peer.approvePlugin((await peer.reviewPlugin(artifactPath, sha256)).reviewId);
        const instances = () => started.mock.calls[0]?.[0].ledger.snapshot().instances;
        expect(instances()).toBe(1);
        const second = await call("client.session.create", { profileId });
        expect((second["session"] as ControlObject)["id"]).not.toBe(first);
        // A review is answered only after the hosts have followed the switch.
        await peer.reviewPlugin(artifactPath, sha256);
        await call("client.session.open", { sessionId: first, whileIdle: true });
        await peer.reviewPlugin(artifactPath, sha256);
        expect(started).toHaveBeenCalledTimes(1);
        expect(instances()).toBe(1);
      } finally {
        started.mockRestore();
        await connection.close();
        await application.close();
      }
    });
  });
}, 60000);

const crash = (host: ProcessPluginHost) =>
  (host as unknown as { session: { stop(): Promise<unknown> } }).session.stop();

it("a plugin whose process died is started again, and stays retryable after repeated crashes", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const hostsStarted: ProcessPluginHost[] = [];
    const instanceIds = new Map<ProcessPluginHost, string>();
    const real = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (...args) => {
      const host = await real(...args);
      hostsStarted.push(host);
      instanceIds.set(host, args[0].instance.instanceId);
      return host;
    });
    try {
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
      );
      expect(commands(runtime, "profile").length).toBeGreaterThan(0);
      const initial = hostsStarted.length;
      // The process dies on its own: the command comes back without anyone restarting the runtime.
      await crash(hostsStarted[0] as ProcessPluginHost);
      await eventually(() => expect(commands(runtime, "profile").length).toBeGreaterThan(0));
      await eventually(() => expect(hostsStarted.length).toBe(initial + 1));
      // Once the automatic budget is spent the failure is visible, and a refresh retries it.
      const isHalted = () =>
        management
          .list()
          .packages[0]?.remaining?.some((reason) => reason.includes("restart it to retry")) ??
        false;
      const published = () =>
        runtime.generations
          .current()
          .bindings.some(
            ({ instance }) =>
              instance.instanceId ===
              instanceIds.get(hostsStarted[hostsStarted.length - 1] as ProcessPluginHost),
          );
      for (let round = 0; round < 4; round++) {
        const before = hostsStarted.length;
        await crash(hostsStarted[before - 1] as ProcessPluginHost);
        // The crashed host stays selected until its replacement is published; crash the
        // replacement only then (or once the budget is spent), so no restart is still activating.
        await eventually(() =>
          expect(isHalted() || (hostsStarted.length > before && published())).toBe(true),
        );
      }
      expect(management.list().packages[0]).toMatchObject({
        state: "failed",
        remaining: [expect.stringContaining("stopped")],
      });
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(commands(runtime, "profile").length).toBeGreaterThan(0);
      expect(management.list().packages[0]).toMatchObject({ state: "active" });
      const last = hostsStarted[hostsStarted.length - 1] as ProcessPluginHost;
      expect(last.removalStatus().failure).toBeUndefined();
    } finally {
      started.mockRestore();
    }
  });
}, 60000);

it("a crash restart leaves other halted packages down until they are restarted themselves", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      profiles.splice(1);
      profiles[0]?.packages.push({ origin: "fixture", packageId: "second", enabled: true });
      const latest = new Map<string, ProcessPluginHost>();
      const latestInstance = new Map<string, string>();
      const real = ProcessPluginHost.start.bind(ProcessPluginHost);
      const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (...args) => {
        const host = await real(...args);
        latest.set(args[0].instance.package.id, host);
        latestInstance.set(args[0].instance.package.id, args[0].instance.instanceId);
        return host;
      });
      const state = (id: string) =>
        management.list().packages.find(({ binding }) => binding.manifest.identity.id === id)
          ?.state;
      const isHalted = (id: string) =>
        management
          .list()
          .packages.find(({ binding }) => binding.manifest.identity.id === id)
          ?.remaining?.some((reason) => reason.includes("restart it to retry")) ?? false;
      const published = (id: string) =>
        runtime.generations
          .current()
          .bindings.some(({ instance }) => instance.instanceId === latestInstance.get(id));
      const halt = async (id: string) => {
        for (let round = 0; round < 4; round++) {
          // The crashed host stays selected until its replacement is published; crash the
          // replacement only then (or once the budget is spent), so no restart is still activating.
          const crashed = latestInstance.get(id);
          await crash(latest.get(id) as ProcessPluginHost);
          await eventually(() =>
            expect(isHalted(id) || (latestInstance.get(id) !== crashed && published(id))).toBe(
              true,
            ),
          );
        }
        await eventually(() => expect(isHalted(id)).toBe(true));
        expect(state(id)).toBe("failed");
      };
      try {
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
        );
        const second = replacement("second");
        await management.approve(
          "user",
          (await management.review("user", second.artifactPath, second.sha256)).reviewId,
        );
        await halt("managed");
        const halted = latest.get("managed");
        // A different package's crash restarts that package only.
        const before = latest.get("second");
        await crash(before as ProcessPluginHost);
        await eventually(() => expect(latest.get("second")).not.toBe(before));
        await eventually(() => expect(state("second")).toBe("active"));
        expect(latest.get("managed")).toBe(halted);
        expect(state("managed")).toBe("failed");
        expect(state("second")).toBe("active");
        await halt("second");
        // Restarting one clears its halt and keeps the other one's reason.
        await runtime.restart("fixture", "managed");
        expect(state("managed")).toBe("active");
        expect(state("second")).toBe("failed");
      } finally {
        started.mockRestore();
      }
    },
  );
}, 60000);

it("disabling one plugin is not blocked by another single-writer plugin a profile without a host also enables", async () => {
  await managedFixture(async ({ management, runtime, profiles, hosting, replacement }) => {
    hosting.only = new Set(["profile"]);
    // "other" enables both packages but is not in use, so it has no host whose state to replace.
    for (const profile of profiles)
      profile.packages.push({ origin: "fixture", packageId: "second", enabled: true });
    for (const id of ["managed", "second"]) {
      const artifact = replacement(id, { schema: 1, concurrentGenerationWrites: false });
      await management.approve(
        "user",
        (await management.review("user", artifact.artifactPath, artifact.sha256)).reviewId,
      );
    }
    const second = profiles[0]?.packages.find(({ packageId }) => packageId === "second");
    if (!second) throw new Error("fixture package missing");
    second.enabled = false;
    await runtime.refresh({ retainUnchangedHosts: true });
    expect(commands(runtime, "profile").length).toBeGreaterThan(0);
    second.enabled = true;
    await runtime.refresh({ retainUnchangedHosts: true });
    expect(commands(runtime, "profile").length).toBeGreaterThan(0);
  });
}, 60000);
