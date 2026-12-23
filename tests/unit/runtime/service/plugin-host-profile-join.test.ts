import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { twoFolders, type Fixture, type Started } from "./plugin-host-folders.fixture.ts";

// A package whose state cannot take two generations writing at once. A second profile shown in a
// folder where the first profile's writer runs must join that writer's generation: selecting a new
// one would quiesce the writer and wait on a lease it cannot win.
const single = { schema: 1, concurrentGenerationWrites: false } as const;

const startedIn = (started: Started[], folder: string) =>
  started.filter((item) => item.workspace === folder);
/** Whether any process of the host still runs. */
const alive = async (item: Started | undefined) => (await item?.host.usage()) !== undefined;
const profilesIn = (fixture: Fixture, folder: string) =>
  fixture.runtime
    .hostsOf(folder)
    .map(({ instance }) => instance.profileId)
    .toSorted();
const generationsIn = (fixture: Fixture, folder: string) => [
  ...new Set(fixture.runtime.hostsOf(folder).map(({ instance }) => instance.generation)),
];
const commandsOf = (fixture: Fixture, profileId: string, folder: string) =>
  fixture.runtime.dispatcher
    .discover({ profileId, workspaceIdentity: folder })
    .filter(({ descriptor }) => descriptor.kind === "command");
const show = (fixture: Fixture, profiles: string[]) => {
  fixture.hosting.only = new Set(profiles);
  return fixture.runtime.refresh({ retainUnchangedHosts: true });
};
/** Runs the profile's first command as a turn in `folder`, which wakes that profile's host. */
const invokeIn = async (fixture: Fixture, profileId: string, folder: string) => {
  const [command] = commandsOf(fixture, profileId, folder);
  if (!command) throw new Error(`no command for ${profileId}`);
  return fixture.runtime.dispatcher.invoke(
    { registrationId: command.registrationId, expectedRevision: command.revision },
    {},
    {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      profileId,
      workspaceIdentity: folder,
      configRevision: "config",
      submissionId: `wake-${profileId}`,
      clientId: "user",
      admittedConfig: {},
      permissionCeiling: [],
    },
  ).completed;
};

it("a second profile shown in A starts its single-writer host beside the first profile's", async () => {
  await twoFolders(
    false,
    async ({ a, started, fixture }) => {
      expect(profilesIn(fixture, a)).toEqual(["profile"]);
      const [first] = startedIn(started, a);
      const before = generationsIn(fixture, a);
      expect(before).toHaveLength(1);
      expect(commandsOf(fixture, "other", a)).toEqual([]);
      // A window in A shows the other profile too, as saving a copy of the profile does.
      await show(fixture, ["profile", "other"]);
      expect(profilesIn(fixture, a)).toEqual(["other", "profile"]);
      // The first profile's writer kept its process and lease: it joined, nothing was quiesced.
      expect(await alive(first)).toBe(true);
      expect(startedIn(started, a)).toHaveLength(2);
      // Both profiles' hosts run in the one generation the first writer started in.
      expect(generationsIn(fixture, a)).toEqual(before);
      // The joined profile's contributions are published.
      expect(commandsOf(fixture, "other", a)).not.toEqual([]);
      // Its window closing stops only the other profile's host; the first writer keeps running.
      await show(fixture, ["profile"]);
      expect(profilesIn(fixture, a)).toEqual(["profile"]);
      expect(await alive(first)).toBe(true);
      expect(startedIn(started, a)).toHaveLength(2);
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("a failed profile join stops only the joining host in the shared folder", async () => {
  await twoFolders(
    false,
    async ({ a, started, fixture }) => {
      const { generations } = fixture.runtime;
      const revision = generations.current().graph.revision;
      const [first] = startedIn(started, a);
      const join = vi.spyOn(generations, "join").mockImplementationOnce(() => {
        throw new Error("join refused");
      });
      await expect(show(fixture, ["profile", "other"])).rejects.toThrow("join refused");
      join.mockRestore();
      const late = startedIn(started, a).at(-1);
      expect(late).not.toBe(first);
      expect(await alive(late)).toBe(false);
      expect(profilesIn(fixture, a)).toEqual(["profile"]);
      expect(generations.isPrepared(revision)).toBe(false);
      expect(await alive(first)).toBe(true);
      expect(commandsOf(fixture, "other", a)).toEqual([]);
      // Nothing half-joined is left behind: the next refresh joins the profile cleanly.
      await fixture.runtime.refresh({ retainUnchangedHosts: true });
      expect(profilesIn(fixture, a)).toEqual(["other", "profile"]);
      expect(generations.current().graph.revision).toBe(revision);
      expect(await alive(first)).toBe(true);
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("a parked writer stays selected while another profile joins and wakes as the same instance", async () => {
  await twoFolders(
    false,
    async ({ a, started, fixture }) => {
      const { runtime } = fixture;
      const [first] = startedIn(started, a);
      const crashed = runtime.hostsOf(a).map(({ instance }) => instance.instanceId);
      // The crash restart brings the writer back from its record, parked with no worker.
      await first?.crash();
      const parked = await eventually(() => {
        const [entry] = runtime.hostsOf(a);
        if (!entry?.host.isParked || crashed.includes(entry.instance.instanceId))
          throw new Error("writer not parked yet");
        return entry;
      });
      const revision = runtime.generations.current().graph.revision;
      await show(fixture, ["profile", "other"]);
      expect(profilesIn(fixture, a)).toEqual(["other", "profile"]);
      expect(runtime.generations.current().graph.revision).toBe(revision);
      expect((await invokeIn(fixture, "profile", a)).status).toBe("completed");
      const woken = runtime.hostsOf(a).find(({ instance }) => instance.profileId === "profile");
      expect(woken?.instance.instanceId).toBe(parked.instance.instanceId);
      expect(woken?.host.isParked).toBe(false);
      expect(woken && runtime.generations.selects(woken.instance)).toBe(true);
      expect(runtime.generations.current().graph.revision).toBe(revision);
    },
    { hostedIn: (_b, a) => a, state: single, build: "build-1" },
  );
}, 60000);

it("a shown profile enabling a writer another profile runs joins; disabling it stops only its host", async () => {
  await twoFolders(
    false,
    async ({ a, started, fixture }) => {
      const mine = fixture.profiles.find(({ profileId }) => profileId === "profile");
      if (!mine) throw new Error("profile missing");
      const writer = mine.packages.find(({ packageId }) => packageId === "writer");
      if (!writer) throw new Error("writer missing");
      // Only the other profile runs the writer at first.
      await show(fixture, ["other"]);
      writer.enabled = false;
      await show(fixture, ["profile", "other"]);
      expect(profilesIn(fixture, a)).toEqual(["other"]);
      const theirs = startedIn(started, a).at(-1);
      const before = generationsIn(fixture, a);
      const join = vi.spyOn(fixture.runtime.generations, "join");
      writer.enabled = true;
      await fixture.runtime.refresh({ retainUnchangedHosts: true });
      expect(profilesIn(fixture, a)).toEqual(["other", "profile"]);
      expect(join).toHaveBeenCalledTimes(1);
      expect(generationsIn(fixture, a)).toEqual(before);
      expect(await alive(theirs)).toBe(true);
      // Disabling drops a binding, so it selects rather than joins, and stops only that host.
      const mineStarted = startedIn(started, a).at(-1);
      writer.enabled = false;
      await fixture.runtime.refresh({ retainUnchangedHosts: true });
      expect(join).toHaveBeenCalledTimes(1);
      expect(profilesIn(fixture, a)).toEqual(["other"]);
      expect(await alive(mineStarted)).toBe(false);
      expect(await alive(theirs)).toBe(true);
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("copying a profile in a second window starts the copy's writer without waiting on the first's lease", async () => {
  await managedFixture(async ({ replacement, workspace }) => {
    const writer = replacement("managed", single);
    await withShortStateDirectory("sypi-pjoin-", async (appState) => {
      const hosts: { host: ProcessPluginHost; stopped: boolean }[] = [];
      const real = ProcessPluginHost.start.bind(ProcessPluginHost);
      const start = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
        const host = await real(input);
        const seen = { host, stopped: false };
        hosts.push(seen);
        const shutdown = host.shutdown.bind(host);
        host.shutdown = async (reason) => {
          seen.stopped = true;
          return shutdown(reason);
        };
        return host;
      });
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      const connect = () =>
        connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
        });
      const first = await connect();
      const second = await connect();
      const written: string[] = [];
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
      const quiesce = vi.spyOn(PluginGenerationRegistry.prototype, "quiesceWriters");
      const joins = vi.spyOn(PluginGenerationRegistry.prototype, "join");
      try {
        const peer = createRemoteProfilePeer(first);
        if (!peer.reviewPlugin || !peer.approvePlugin) throw new Error("plugin management missing");
        const original = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(writer.artifactPath, writer.sha256);
        await peer.approvePlugin(review.reviewId);
        await eventually(() => expect(hosts).toHaveLength(1));
        const [running] = hosts;
        quiesce.mockClear();
        joins.mockClear();
        const other = createRemoteProfilePeer(second);
        await other.openWorkspace();
        const copied = await other.saveDraftAsCopy(original, "Copy");
        if (copied.status !== "copied") throw new Error("copy missing");
        await other.selectProfile(copied.profile.id);
        // Hosts follow the selected session in the background: the copy's writer starts beside
        // the first window's, which keeps running.
        await eventually(() => expect(hosts).toHaveLength(2));
        // A started host is not yet a joined one: a failed join still stops it and reports.
        await eventually(() => expect(joins).toHaveReturned());
        expect(running?.stopped).toBe(false);
        expect(quiesce).not.toHaveBeenCalled();
        expect(written.filter((line) => line.includes("plugin reconciliation failed"))).toEqual([]);
      } finally {
        stderr.mockRestore();
        start.mockRestore();
        quiesce.mockRestore();
        joins.mockRestore();
        await first.close();
        await second.close();
        await app.close();
      }
    });
  }, true);
}, 60000);
