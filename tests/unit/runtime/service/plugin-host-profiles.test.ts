import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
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
      await vi.waitFor(() => expect(commands(runtime, "profile")).toEqual([]));
      await vi.waitFor(() => expect(instances()).toBe(1));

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

/** Ten times the slowest retire measured under load (about 2 s); reaching it means a host never retired. */
const RETIRE_DEADLINE_MS = 20_000;
// Enough profile hops that one leaked host per hop would pile up well past a single host.
const HOPS = 130;

/** Waits for the switch to start its host, then for every earlier host's process to finish retiring. */
async function retirePrevious(
  started: { mock: { calls: unknown[]; results: { value: unknown }[] } },
  before: number,
): Promise<void> {
  await vi.waitFor(() => expect(started.mock.calls.length).toBeGreaterThan(before), {
    timeout: RETIRE_DEADLINE_MS,
  });
  const hosts = await Promise.all(
    started.mock.results.map(({ value }) => value as Promise<ProcessPluginHost>),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`an earlier plugin host did not retire within ${RETIRE_DEADLINE_MS} ms`)),
      RETIRE_DEADLINE_MS,
    );
  });
  try {
    await Promise.race([
      Promise.all(hosts.slice(0, -1).map(({ completed }) => completed)),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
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
        // Each new session is a profile; every hop retires the previous profile's host.
        for (let index = 0; index < HOPS; index++) {
          const copied = (await call("client.profile.copy", {
            profileId: current,
            displayName: `session ${index}`,
          })) as { result: { status: string; profile: { id: string } } };
          expect(copied.result.status).toBe("copied");
          current = copied.result.profile.id;
          const before = started.mock.calls.length;
          await call("client.profile.select", { profileId: current, whileIdle: true });
          await retirePrevious(started, before);
          expect(instances()).toBe(1);
        }
        expect(started.mock.calls.length).toBeGreaterThan(HOPS);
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
        await connection.close();
        await application.close();
      }
    });
  });
}, 120000);

/** Time for the background pass that follows a session switch. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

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
        await settle();
        await call("client.session.open", { sessionId: first, whileIdle: true });
        await settle();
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
      await vi.waitFor(() => expect(commands(runtime, "profile").length).toBeGreaterThan(0), {
        timeout: 10000,
      });
      await vi.waitFor(() => expect(hostsStarted.length).toBe(initial + 1), { timeout: 10000 });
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
        await vi.waitFor(
          () => expect(isHalted() || (hostsStarted.length > before && published())).toBe(true),
          { timeout: 10000 },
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
          await vi.waitFor(
            () =>
              expect(isHalted(id) || (latestInstance.get(id) !== crashed && published(id))).toBe(
                true,
              ),
            { timeout: 10000 },
          );
        }
        await vi.waitFor(() => expect(isHalted(id)).toBe(true), { timeout: 10000 });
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
        await vi.waitFor(() => expect(latest.get("second")).not.toBe(before), { timeout: 10000 });
        await vi.waitFor(() => expect(state("second")).toBe("active"), { timeout: 10000 });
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
