import { expect, it, vi } from "vitest";
import type * as PluginRequests from "../../../../packages/runtime/src/service/application/dispatch/plugin-requests.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { InstallReceiptStore } from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { commandBarrier, managedFixture } from "../../../helpers/plugin-management-fixture.ts";

const BUSY = "Plugins are starting or restarting; try again in a moment.";
const single = { schema: 1, concurrentGenerationWrites: false } as const;
const noop = (): void => undefined;

/** Runs `action` while another pass holds activation, freeing it however the action ends. */
async function whileHeld(
  runtime: { generations: PluginGenerationRegistry },
  action: () => Promise<unknown>,
) {
  const release = runtime.generations.holdActivation();
  try {
    return await action();
  } finally {
    release();
  }
}

/** A promise the test settles by hand. */
function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open = noop;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

const installedIds = async (plugins: { listPlugins: Plugins["listPlugins"] }) =>
  (await plugins.listPlugins()).packages
    .map(({ binding }) => binding.manifest.identity.id)
    .toSorted();

/**
 * Told once the runtime has taken up a plugin change. The handler runs up to its wait for the
 * switch's hosts before returning, so by then a change that waits is waiting.
 */
const changes = vi.hoisted(() => ({ arrived: undefined as (() => void) | undefined }));
vi.mock(
  "../../../../packages/runtime/src/service/application/dispatch/plugin-requests.ts",
  async (load) => {
    const actual = await load<typeof PluginRequests>();
    return {
      ...actual,
      handlePluginRequest: (...args: Parameters<typeof actual.handlePluginRequest>) => {
        const handled = actual.handlePluginRequest(...args);
        if (args[1].call.method !== "client.plugins.list") changes.arrived?.();
        return handled;
      },
    };
  },
);

type Peer = ReturnType<typeof createRemoteProfilePeer>;
type Plugins = ReturnType<typeof createPluginClient>;
type Fixture = Parameters<Parameters<typeof managedFixture>[0]>[0];

/**
 * Installs a single-writer package, then a second window selects a copied profile whose host start
 * is held, so a background session refresh holds activation while `act` runs in the first window. The held start opens on the first
 * refusal, or once the runtime holds the change that has to wait; `act` gets which it was.
 */
async function duringSessionSwitch<T>(
  prepare: (peer: Peer, fixture: Fixture) => Promise<T>,
  act: (plugins: Plugins, prepared: T, openedBy: () => string) => Promise<void>,
) {
  await managedFixture(async (fixture) => {
    const writer = fixture.replacement("managed", single);
    await withShortStateDirectory("sypi-pact-", async (appState) => {
      const starting = gate();
      const started: ProcessPluginHost[] = [];
      const real = ProcessPluginHost.start.bind(ProcessPluginHost);
      const start = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
        if (started.length === 1) await starting.wait;
        const host = await real(input);
        started.push(host);
        return host;
      });
      let opener = "nothing";
      // Finds the runtime's registry; its own spy then sees the switch's refusals.
      const holds = vi.spyOn(PluginGenerationRegistry.prototype, "holdActivation");
      let hold: { mockRestore(): void } | undefined;
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: fixture.workspace,
      });
      const connect = () =>
        connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
        });
      const client = await connect();
      const second = await connect();
      try {
        const peer = createRemoteProfilePeer(client);
        if (!peer.reviewPlugin || !peer.approvePlugin) throw new Error("plugin management missing");
        const original = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(writer.artifactPath, writer.sha256);
        await peer.approvePlugin(review.reviewId);
        await eventually(() => expect(started).toHaveLength(1));
        const [registry] = holds.mock.contexts.filter(
          (context): context is PluginGenerationRegistry =>
            context instanceof PluginGenerationRegistry,
        );
        if (!registry) throw new Error("activation never held");
        holds.mockRestore();
        const holding = registry.holdActivation.bind(registry);
        hold = vi.spyOn(registry, "holdActivation").mockImplementation(() => {
          try {
            return holding();
          } catch (error) {
            if (started.length === 1) opener = "refusal";
            starting.open();
            throw error;
          }
        });
        const prepared = await prepare(peer, fixture);
        const copied = await peer.saveDraftAsCopy(original, "Copy");
        if (copied.status !== "copied") throw new Error("copy missing");
        const switcher = createRemoteProfilePeer(second);
        await switcher.openWorkspace();
        await switcher.selectProfile(copied.profile.id);
        await eventually(() => expect(start).toHaveBeenCalledTimes(2));
        // Listened to only now: the next change asked for is `act`'s, sent while the switch holds.
        changes.arrived = () => {
          opener = "wait";
          starting.open();
        };
        const acting = act(
          createPluginClient(client, portableContributionMode),
          prepared,
          () => opener,
        );
        // An action that settles without either leaves nothing to hold the start for.
        void acting.catch(() => undefined).then(() => starting.open());
        await acting;
      } finally {
        changes.arrived = undefined;
        hold?.mockRestore();
        holds.mockRestore();
        start.mockRestore();
        await second.close();
        await client.close();
        await app.close();
      }
    });
  }, true);
}

it("a removal made while a session switch starts hosts waits for them instead of being refused", async () => {
  await duringSessionSwitch(
    async () => undefined,
    async (plugins, _prepared, openedBy) => {
      const removed = await plugins.removePlugin("fixture", "managed", "drain", true);
      expect(removed, `start opened by ${openedBy()}`).toEqual({
        status: "removed",
        remaining: [],
      });
    },
  );
});

it("a review made while another window's switch starts hosts waits for them and stays approvable", async () => {
  await duringSessionSwitch(
    async (_peer, { replacement }) => replacement("other-package"),
    async (plugins, other, openedBy) => {
      const approved = await plugins
        .reviewPlugin(other.artifactPath, other.sha256)
        .then(({ reviewId }) => plugins.approvePlugin(reviewId))
        .catch((error: unknown) => error);
      expect(approved, `start opened by ${openedBy()}`).not.toBeInstanceOf(Error);
      expect(await installedIds(plugins)).toEqual(["managed", "other-package"]);
    },
  );
});

it("a restart made while another window's switch starts hosts waits for them instead of being refused", async () => {
  await duringSessionSwitch(
    async () => undefined,
    async (plugins, _prepared, openedBy) => {
      const restarted = await plugins
        .restartPlugin("fixture", "managed")
        .catch((error: unknown) => error);
      expect(restarted, `start opened by ${openedBy()}`).not.toBeInstanceOf(Error);
      expect((await plugins.listPlugins()).packages.map(({ state }) => state)).toEqual(["active"]);
    },
  );
});

it("disabling made while another window's switch starts hosts waits for them instead of being refused", async () => {
  await duringSessionSwitch(
    async () => undefined,
    async (plugins, _prepared, openedBy) => {
      const disabled = await plugins
        .setPluginEnabled("fixture", "managed", "global", false)
        .catch((error: unknown) => error);
      expect(disabled, `start opened by ${openedBy()}`).not.toBeInstanceOf(Error);
      expect((await plugins.listPlugins()).packages.map(({ enabled }) => enabled)).toEqual([false]);
    },
  );
});

it("a removal refused for a busy activation changes nothing and succeeds once it frees", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    const states = () =>
      management.list().packages.map(({ binding, enabled, state, remaining }) => ({
        id: binding.manifest.identity.id,
        enabled,
        state,
        remaining,
      }));
    expect(states()).toEqual([{ id: "managed", enabled: true, state: "active", remaining: [] }]);
    await expect(
      whileHeld(runtime, () => management.remove("fixture", "managed", "drain", true)),
    ).rejects.toThrow(BUSY);
    expect(states()).toEqual([{ id: "managed", enabled: true, state: "active", remaining: [] }]);
    // The host was neither fenced nor disabled: its command still runs.
    await commandBarrier(runtime.dispatcher);
    expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
      status: "removed",
      remaining: [],
    });
  });
});

it("an approval refused for a busy activation keeps its review open", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    await expect(
      whileHeld(runtime, () => management.approve("user", review.reviewId)),
    ).rejects.toThrow(BUSY);
    await management.approve("user", review.reviewId);
    await commandBarrier(runtime.dispatcher);
  });
});

it("an approval refused because the plugins changed still spends its review", async () => {
  await managedFixture(async ({ management, artifactPath, sha256, replacement }) => {
    const pending = await management.review("user", artifactPath, sha256);
    const other = replacement("other-package");
    await management.approve(
      "user",
      (await management.review("user", other.artifactPath, other.sha256)).reviewId,
    );
    await expect(management.approve("user", pending.reviewId)).rejects.toThrow(
      "Plugins changed since you reviewed; review again.",
    );
    await expect(management.approve("user", pending.reviewId)).rejects.toThrow(
      "This review is no longer open; review the plugin again.",
    );
  });
});

it("a removal made while a crash recovery restarts the host waits for it instead of being refused", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const hosts: ProcessPluginHost[] = [];
    const real = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
      const host = await real(input);
      hosts.push(host);
      return host;
    });
    const waitTurn = runtime.generations.waitActivation.bind(runtime.generations);
    const recovering = gate();
    let armed = false;
    // Opens once the recovery started by the crash below holds activation.
    const held = vi.spyOn(runtime.generations, "waitActivation").mockImplementation(async () => {
      const release = await waitTurn();
      if (armed) recovering.open();
      return release;
    });
    try {
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
      );
      armed = true;
      const [host] = hosts.slice(-1);
      if (!host) throw new Error("host missing");
      await (host as unknown as { session: { stop(): Promise<unknown> } }).session.stop();
      await recovering.wait;
      expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
        status: "removed",
        remaining: [],
      });
    } finally {
      held.mockRestore();
      started.mockRestore();
    }
  });
});

it("a refresh that waited behind another window's join plans again against the joined hosts", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const other = profiles[1];
    if (!other) throw new Error("second profile missing");
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    other.packages = [];
    other.configRevision = "left";
    await runtime.refresh();
    expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
    const registry = runtime.generations;
    const queued = gate();
    let waits = 0;
    const waitTurn = registry.waitActivation.bind(registry);
    const wait = vi.spyOn(registry, "waitActivation").mockImplementation(() => {
      waits++;
      if (waits === 2) queued.open();
      return waitTurn();
    });
    const started = vi.spyOn(ProcessPluginHost, "start");
    try {
      const release = registry.holdActivation();
      other.packages = [{ origin: "fixture", packageId: "managed", enabled: true }];
      other.configRevision = "joined";
      let joining: Promise<void>;
      let replacing: Promise<void>;
      try {
        // The join queues first; the plain refresh planned before it ran, when "other" had no host.
        joining = runtime.refresh({ retainUnchangedHosts: true });
        replacing = runtime.refresh();
        await queued.wait;
      } finally {
        release();
      }
      await Promise.all([joining, replacing]);
      // Planned again, the plain refresh replaces both concurrent writers, the joined one included.
      expect(started.mock.calls.map(([input]) => input.instance.profileId).toSorted()).toEqual([
        "other",
        "other",
        "profile",
      ]);
    } finally {
      started.mockRestore();
      wait.mockRestore();
    }
  });
});

it("session hosts refused a turn retry once per wait bound and start once the turn frees", async () => {
  const bound = 40;
  await managedFixture(async (fixture) => {
    await withShortStateDirectory("sypi-pact-", async (appState) => {
      const holds = vi.spyOn(PluginGenerationRegistry.prototype, "holdActivation");
      let waited = 0;
      // Equal-length timers fire in creation order: a wait's probe has fired before the next wait
      // starts only if the first spent its whole bound queued.
      let probeFired = true;
      const spent: boolean[] = [];
      const retried = gate();
      const waiting: (this: PluginGenerationRegistry) => Promise<() => void> = Reflect.get(
        PluginGenerationRegistry.prototype,
        "waitActivation",
      );
      const waits = vi.spyOn(PluginGenerationRegistry.prototype, "waitActivation");
      waits.mockImplementation(function (this: PluginGenerationRegistry) {
        spent.push(probeFired);
        probeFired = false;
        setTimeout(() => (probeFired = true), bound);
        if (++waited === 4) retried.open();
        return waiting.call(this);
      });
      const start = vi.spyOn(ProcessPluginHost, "start");
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: fixture.workspace,
        pluginActivationWaitMs: bound,
      });
      const connect = () =>
        connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
        });
      const client = await connect();
      const second = await connect();
      try {
        const peer = createRemoteProfilePeer(client);
        if (!peer.reviewPlugin || !peer.approvePlugin) throw new Error("plugin management missing");
        const original = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(fixture.artifactPath, fixture.sha256);
        await peer.approvePlugin(review.reviewId);
        await eventually(() => expect(start).toHaveBeenCalledTimes(1));
        const [registry] = holds.mock.contexts.filter(
          (context): context is PluginGenerationRegistry =>
            context instanceof PluginGenerationRegistry,
        );
        if (!registry) throw new Error("activation never held");
        const copied = await peer.saveDraftAsCopy(original, "Copy");
        if (copied.status !== "copied") throw new Error("copy missing");
        const release = registry.holdActivation();
        waited = 0;
        spent.length = 0;
        probeFired = true;
        try {
          const switcher = createRemoteProfilePeer(second);
          await switcher.openWorkspace();
          await switcher.selectProfile(copied.profile.id);
          await retried.wait;
        } finally {
          release();
        }
        // Every retry spent a whole bound queued first: a refusal never loops straight back.
        expect(spent.slice(1, 4)).toEqual([true, true, true]);
        await eventually(() => expect(start).toHaveBeenCalledTimes(2));
      } finally {
        waits.mockRestore();
        holds.mockRestore();
        start.mockRestore();
        await second.close();
        await client.close();
        await app.close();
      }
    });
  }, true);
});

it("a removal whose drain ends while another pass holds activation takes the turn after it", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    await management.approve(
      "user",
      (await management.review("user", artifactPath, sha256)).reviewId,
    );
    const registry = runtime.generations;
    const hold = registry.holdActivation.bind(registry);
    const waitTurn = registry.waitActivation.bind(registry);
    const queued = gate();
    let other = noop;
    // Another pass takes the turn right after the removal's busy check lets it go, before the drain.
    const probe = vi.spyOn(registry, "holdActivation").mockImplementationOnce(() => {
      const release = hold();
      return () => {
        release();
        other = hold();
      };
    });
    const wait = vi.spyOn(registry, "waitActivation").mockImplementation(() => {
      const turn = waitTurn();
      queued.open();
      return turn;
    });
    try {
      const removing = management
        .remove("fixture", "managed", "drain", true)
        .catch((error: unknown) => error);
      // A removal refused instead of queued settles first and fails below.
      await Promise.race([queued.wait, removing]);
      other();
      expect(await removing).toEqual({ status: "removed", remaining: [] });
      expect(management.list().packages).toEqual([]);
    } finally {
      other();
      wait.mockRestore();
      probe.mockRestore();
    }
  });
});

it("a refresh whose graph moved on three waits plans again each time and settles once it stops", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, stateDirectory, workspace }) => {
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
      );
      // Another window's runtime, committing to the same receipts.
      const elsewhere = new InstallReceiptStore({ stateDirectory, workspaceDirectory: workspace });
      const registry = runtime.generations;
      const waitTurn = registry.waitActivation.bind(registry);
      const order: string[] = [];
      let waits = 0;
      const wait = vi.spyOn(registry, "waitActivation").mockImplementation(async () => {
        const n = ++waits;
        if (n > 3) {
          order.push(`queued ${n}`);
          const release = await waitTurn();
          order.push(`turn ${n}`);
          return release;
        }
        // Another window holds the turn and commits a new graph while this pass waits.
        const holder = registry.holdActivation();
        const turn = waitTurn();
        order.push(`queued ${n}`);
        const graph = elsewhere.currentGraphRevisionForAdmission();
        elsewhere.commit(elsewhere.prepare(graph.revision, { ...graph, revision: `moved-${n}` }));
        order.push(`released ${n}`);
        holder();
        const release = await turn;
        order.push(`turn ${n}`);
        return release;
      });
      try {
        await runtime.refresh();
        expect(order).toEqual([
          ...[1, 2, 3].flatMap((n) => [`queued ${n}`, `released ${n}`, `turn ${n}`]),
          "queued 4",
          "turn 4",
        ]);
        expect(management.list().packages[0]?.state).toBe("active");
      } finally {
        wait.mockRestore();
      }
    },
  );
});
