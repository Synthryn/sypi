import { join as joinPath } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { twoFolders, type Fixture, type Started } from "./plugin-host-folders.fixture.ts";

// A package whose state cannot take two generations writing at once: a second folder must join the
// selected generation beside its running writer, never migrate away from it.
const single = { schema: 1, concurrentGenerationWrites: false } as const;

const ids = (fixture: Fixture, folder: string) =>
  fixture.runtime
    .hostsOf(folder)
    .map(({ instance }) => instance.package.id)
    .toSorted();
const startedIn = (started: Started[], folder: string) =>
  started.filter((item) => item.workspace === folder);
/** The folders the generation binds, with the launch folder's absent identity filled in. */
const boundFolders = (
  generation: { bindings: readonly { folder?: { identity: string } }[] },
  a: string,
) => [...new Set(generation.bindings.map(({ folder }) => folder?.identity ?? a))].toSorted();
const commands = (fixture: Fixture) =>
  fixture.runtime.dispatcher
    .discover({ profileId: "profile" })
    .filter((record) => record.descriptor.kind === "command");
/** Whether any process of the host still runs. */
const alive = async (item: Started | undefined) => (await item?.host.usage()) !== undefined;

/** Runs the profile's first command as a turn in `folder`, which wakes that folder's host. */
const invokeIn = async (fixture: Fixture, folder: string) => {
  const { dispatcher } = fixture.runtime;
  const command = dispatcher
    .discover({ profileId: "profile", workspaceIdentity: folder })
    .find(({ descriptor }) => descriptor.kind === "command");
  if (!command) throw new Error(`no command in ${folder}`);
  return dispatcher.invoke(
    { registrationId: command.registrationId, expectedRevision: command.revision },
    {},
    {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      profileId: "profile",
      workspaceIdentity: folder,
      configRevision: "config",
      submissionId: `wake-${folder}`,
      clientId: "user",
      admittedConfig: {},
      permissionCeiling: [],
    },
  ).completed;
};
/** Lets queued change signals reach their listeners. */
const settled = () => new Promise((resolve) => setImmediate(resolve));
const listedIn = (fixture: Fixture, folder: string) =>
  fixture.runtime.dispatcher
    .discover({ profileId: "profile", workspaceIdentity: folder })
    .filter(({ descriptor }) => descriptor.kind === "command").length;

/** Shows the profile in A only, then opens B: a window refresh that must not quiesce A's writer. */
const openB = (fixture: Fixture) => {
  delete fixture.hosting.folder;
  return fixture.runtime.refresh({ retainUnchangedHosts: true });
};

it("a single-writer package starts in a folder opened after another folder's host of it", async () => {
  await twoFolders(
    false,
    async ({ a, b, started, fixture }) => {
      expect({ a: ids(fixture, a), b: ids(fixture, b) }).toEqual({ a: ["writer"], b: [] });
      const [first] = startedIn(started, a);
      await openB(fixture);
      expect({ a: ids(fixture, a), b: ids(fixture, b) }).toEqual({
        a: ["writer"],
        b: ["writer"],
      });
      // A's writer kept running: no second start, the same process, and B started once.
      expect(startedIn(started, a)).toEqual([first]);
      expect(await alive(first)).toBe(true);
      expect(startedIn(started, b)).toHaveLength(1);
      expect(boundFolders(fixture.runtime.generations.current(), a)).toEqual([a, b].toSorted());
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("a concurrent package in the same graph joins the late folder beside the single writer", async () => {
  await twoFolders(
    false,
    async ({ a, b, started, fixture }) => {
      expect({ a: ids(fixture, a), b: ids(fixture, b) }).toEqual({
        a: ["managed", "writer"],
        b: [],
      });
      const before = startedIn(started, a);
      await openB(fixture);
      expect({ a: ids(fixture, a), b: ids(fixture, b) }).toEqual({
        a: ["managed", "writer"],
        b: ["managed", "writer"],
      });
      expect(startedIn(started, a)).toEqual(before);
      expect(startedIn(started, b)).toHaveLength(2);
    },
    { hostedIn: (_b, a) => a, state: single, mixed: true },
  );
}, 60000);

it("a lease taken before the join keeps its view while a fresh read sees the late folder", async () => {
  await twoFolders(
    false,
    async ({ a, b, fixture }) => {
      const { generations } = fixture.runtime;
      const revision = generations.current().graph.revision;
      const lease = generations.acquire(revision, "invocation");
      try {
        await openB(fixture);
        // The join keeps the selected revision: in-flight work on it is not retired or drained.
        expect(generations.current().graph.revision).toBe(revision);
        expect(boundFolders(lease.generation, a)).toEqual([a]);
        expect(boundFolders(generations.current(), a)).toEqual([a, b].toSorted());
        expect(boundFolders(generations.acquire(revision, "invocation").generation, a)).toEqual(
          [a, b].toSorted(),
        );
      } finally {
        lease.release();
      }
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("a failed join stops the late folder's hosts, forgets its bindings and leaves A running", async () => {
  await twoFolders(
    false,
    async ({ a, b, started, fixture }) => {
      const { generations } = fixture.runtime;
      const revision = generations.current().graph.revision;
      const [first] = startedIn(started, a);
      const join = vi.spyOn(generations, "join").mockImplementationOnce(() => {
        throw new Error("join refused");
      });
      await expect(openB(fixture)).rejects.toThrow("join refused");
      join.mockRestore();
      const [late] = startedIn(started, b);
      expect(late).toBeDefined();
      expect(await alive(late)).toBe(false);
      expect({ a: ids(fixture, a), b: ids(fixture, b) }).toEqual({ a: ["writer"], b: [] });
      expect(generations.isPrepared(revision)).toBe(false);
      expect(boundFolders(generations.current(), a)).toEqual([a]);
      expect(await alive(first)).toBe(true);
      // A's commands stay listed: the failed join hid nothing of the selected graph.
      expect(commands(fixture)).not.toHaveLength(0);
      // Nothing half-joined is left behind: the next window refresh joins B cleanly.
      await fixture.runtime.refresh({ retainUnchangedHosts: true });
      expect(ids(fixture, b)).toEqual(["writer"]);
      expect(startedIn(started, a)).toEqual([first]);
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("a joined folder starts cold once, then comes back from its record and wakes on first use", async () => {
  await twoFolders(
    false,
    async ({ a, b, fixture, started }) => {
      const { runtime } = fixture;
      const join = async () => {
        delete fixture.hosting.folder;
        await runtime.refresh({ retainUnchangedHosts: true });
      };
      // No record yet for B: the first join launches a worker.
      await join();
      expect(await Promise.all(startedIn(started, b).map(alive))).toEqual([true]);
      fixture.hosting.folder = a;
      await runtime.refresh({ retainUnchangedHosts: true });
      await runtime.releaseFolder(b);
      // B's record (kept per folder) lets the next join stand it up with no worker, beside A's writer.
      await join();
      const [cold, recorded] = startedIn(started, b);
      expect(await Promise.all([cold, recorded].map(alive))).toEqual([false, false]);
      expect(runtime.hostsOf(b).map(({ host }) => host.isParked)).toEqual([true]);
      expect((await invokeIn(fixture, b)).status).toBe("completed");
      expect(await alive(recorded)).toBe(true);
      expect(await Promise.all(startedIn(started, a).map(alive))).toEqual([true]);
    },
    { hostedIn: (_b, a) => a, state: single, build: "build-1" },
  );
}, 60000);

it("a migration under way when B opens sends B through selection: no join, no host started", async () => {
  await twoFolders(
    false,
    async ({ a, b, started, fixture }) => {
      const { generations } = fixture.runtime;
      const revision = generations.current().graph.revision;
      // A fence on another store stands for a migration that began before the window refresh.
      const release = await generations.quiesceWriters(revision, joinPath(b, "other-store"), 0);
      try {
        // Selection then has to migrate A's writer, whose lease blocks it.
        await expect(openB(fixture)).rejects.toThrow("state migration blocked by lease");
      } finally {
        release();
      }
      expect(startedIn(started, b)).toEqual([]);
      expect({ a: ids(fixture, a), b: ids(fixture, b) }).toEqual({ a: ["writer"], b: [] });
      expect(generations.current().graph.revision).toBe(revision);
      // With the migration over, the next window refresh joins B.
      await fixture.runtime.refresh({ retainUnchangedHosts: true });
      expect(ids(fixture, b)).toEqual(["writer"]);
    },
    { hostedIn: (_b, a) => a, state: single },
  );
}, 60000);

it("clients told of a change after a join can list the late folder's contributions", async () => {
  await twoFolders(
    false,
    async ({ a, b, fixture }) => {
      const { runtime } = fixture;
      // What a client re-reading on each change signal would list for B.
      const seen: number[] = [];
      runtime.dispatcher.registry.subscribe(() => {
        seen.push(listedIn(fixture, b));
      });
      const joinB = async () => {
        seen.length = 0;
        await openB(fixture);
        await settled();
        expect(listedIn(fixture, b)).toBeGreaterThan(0);
        expect(seen.at(-1)).toBe(listedIn(fixture, b));
      };
      // A cold start, then a join that stands B up from its record without a worker.
      await joinB();
      fixture.hosting.folder = a;
      await runtime.refresh({ retainUnchangedHosts: true });
      await runtime.releaseFolder(b);
      await joinB();
      expect(runtime.hostsOf(b).map(({ host }) => host.isParked)).toEqual([true]);
    },
    { hostedIn: (_b, a) => a, state: single, build: "build-1" },
  );
}, 60000);

it("a parked host in A stays selected while B joins and wakes as the same instance", async () => {
  await twoFolders(
    false,
    async ({ a, b, started, fixture }) => {
      const { runtime } = fixture;
      const { generations } = runtime;
      const [first] = startedIn(started, a);
      const crashed = runtime.hostsOf(a).map(({ instance }) => instance.instanceId);
      // The crash restart brings A back from its record, parked with no worker.
      await first?.crash();
      const parked = await eventually(() => {
        const [entry] = runtime.hostsOf(a);
        if (!entry?.host.isParked || crashed.includes(entry.instance.instanceId))
          throw new Error("A not parked yet");
        return entry;
      });
      const revision = generations.current().graph.revision;
      await openB(fixture);
      expect(ids(fixture, b)).toEqual(["writer"]);
      expect(generations.current().graph.revision).toBe(revision);
      expect((await invokeIn(fixture, a)).status).toBe("completed");
      const [woken] = runtime.hostsOf(a);
      expect(woken?.instance.instanceId).toBe(parked.instance.instanceId);
      expect(woken?.host.isParked).toBe(false);
      expect(woken && generations.selects(woken.instance)).toBe(true);
      expect(generations.current().graph.revision).toBe(revision);
    },
    { hostedIn: (_b, a) => a, state: single, build: "build-1" },
  );
}, 60000);
