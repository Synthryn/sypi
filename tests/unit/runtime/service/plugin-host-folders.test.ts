import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  twoFolders,
  workspaces,
  type Fixture,
  type Started,
} from "./plugin-host-folders.fixture.ts";

/** Replaces the profile's active plugin grants with the same ones scoped to one other folder. */
async function moveGrants({ journal }: Fixture, folder: string) {
  const { grants: store } = journal;
  const { grants } = await store.read("profile");
  const moved = grants.filter((grant) => grant.status === "active");
  for (const grant of moved) {
    const now = await store.read("profile");
    await store.revoke({
      profileId: "profile",
      incarnation: now.incarnation,
      expectedEpoch: now.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: new Date().toISOString(),
    });
  }
  const now = await store.read("profile");
  const consentId = randomUUID();
  await store.approve(
    moved.map((grant) => ({
      approvalId: randomUUID(),
      consentId,
      profileId: "profile",
      workspaceId: folder,
      incarnation: now.incarnation,
      expectedEpoch: now.epoch,
      userOrigin: "user",
      executionId: consentId,
      configRevision: "config",
      operationDigest: grant.id,
      riskRevision: grant.id,
      scope: { kind: "workspace", workspaceId: folder },
      selector: grant.selector,
      grantId: randomUUID(),
      highRiskConfirmed: true,
    })),
    new Date().toISOString(),
  );
}

it("runs one host per folder, each told its own workspace", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    expect(workspaces(started)).toEqual([a, b].toSorted((x, y) => x.localeCompare(y)));
    const live = [...fixture.runtime.hostsOf(a), ...fixture.runtime.hostsOf(b)];
    expect(live).toHaveLength(2);
    expect(new Set(live.map(({ instance }) => instance.instanceId)).size).toBe(2);
    expect(fixture.runtime.hostsOf(b).map(({ instance }) => instance.profileId)).toEqual([
      "profile",
    ]);
  });
});

it("keeps one launch-folder host for a channel package however many folders run", async () => {
  await twoFolders(true, async ({ a, b, started, fixture }) => {
    expect(workspaces(started)).toEqual([a]);
    expect(fixture.runtime.hostsOf(a)).toHaveLength(1);
    expect(fixture.runtime.hostsOf(b)).toEqual([]);
  });
});

it("starts a channel package's launch-folder host for a profile shown only in B, until B lets go", async () => {
  await twoFolders(
    true,
    async ({ a, b, started, fixture }) => {
      const { runtime } = fixture;
      expect(workspaces(started)).toEqual([a]);
      const [host, ...more] = runtime.hostsOf(a);
      expect(more).toEqual([]);
      expect(host?.instance.profileId).toBe("profile");
      expect(runtime.hostsOf(b)).toEqual([]);
      // B's chat reaches it: the launch-folder host holds the channel grant for B.
      expect(runtime.permissions({ profileId: "profile", workspaceIdentity: b })).toContain(
        "channel",
      );
      // B's last window closed: no folder shows the profile any more.
      fixture.hosting.folder = join(b, "closed");
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(runtime.hostsOf(a)).toEqual([]);
    },
    { hostedIn: (b) => b },
  );
});

it("keeps a single-writer channel host while only B shows its profile as another plugin starts and stops", async () => {
  await twoFolders(
    true,
    async ({ a, b, fixture }) => {
      const { runtime, management, profiles } = fixture;
      const [host] = runtime.hostsOf(a);
      expect(host?.instance.profileId).toBe("profile");
      for (const profile of profiles)
        profile.packages.push({ origin: "fixture", packageId: "second", enabled: true });
      const second = fixture.replacement("second");
      await management.approve(
        "user",
        (await management.review("user", second.artifactPath, second.sha256)).reviewId,
        "profile",
      );
      expect(runtime.hostsOf(b).map(({ instance }) => instance.package.id)).toEqual(["second"]);
      for (const profile of profiles)
        for (const item of profile.packages) if (item.packageId === "second") item.enabled = false;
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(runtime.hostsOf(b)).toEqual([]);
      // The channel host carries on through both changes: it was never retired and restarted.
      expect(runtime.hostsOf(a).map(({ instance }) => instance.instanceId)).toEqual([
        host?.instance.instanceId,
      ]);
    },
    { hostedIn: (b) => b, state: { schema: 1, concurrentGenerationWrites: false } },
  );
});

// An explicit refresh restarts concurrent writers and keeps a single writer, wherever its profile shows.
for (const [name, state, restarts] of [
  ["restarts a channel host", undefined, true],
  ["keeps a single-writer channel host", { schema: 1, concurrentGenerationWrites: false }, false],
] as const)
  it(`an explicit refresh ${name} whose profile only B shows, as in the launch folder`, async () => {
    await twoFolders(
      true,
      async ({ a, fixture }) => {
        const { runtime } = fixture;
        const [before] = runtime.hostsOf(a);
        expect(before?.instance.profileId).toBe("profile");
        await runtime.refresh({ retainUnchangedHosts: false });
        const [after, ...more] = runtime.hostsOf(a);
        expect(more).toEqual([]);
        expect(after?.instance.profileId).toBe("profile");
        expect(after?.instance.instanceId === before?.instance.instanceId).toBe(!restarts);
      },
      { hostedIn: (b) => b, ...(state ? { state } : {}) },
    );
  });

it("a fenced single-writer channel host refreshes the same whichever folder shows its profile", async () => {
  const outcomes: unknown[] = [];
  for (const hostedIn of [undefined, (b: string) => b])
    await twoFolders(
      true,
      async ({ a, fixture }) => {
        const { runtime } = fixture;
        const [before] = runtime.hostsOf(a);
        expect(before?.instance.profileId).toBe("profile");
        // The host is up once it has described itself; its observer subscription may still be on
        // the wire. Fencing then would refuse it, the worker would exit and free the writer lease.
        await eventually(() => expect(runtime.events["subscriptions"].size).toBeGreaterThan(0));
        before?.host.fence();
        outcomes.push(
          await runtime.refresh({ retainUnchangedHosts: true }).then(
            () =>
              runtime
                .hostsOf(a)
                .map(({ instance }) => instance.instanceId === before?.instance.instanceId),
            (error: unknown) => String(error).replace(/lease .*/, "lease"),
          ),
        );
      },
      {
        ...(hostedIn ? { hostedIn } : {}),
        state: { schema: 1, concurrentGenerationWrites: false },
      },
    );
  expect(outcomes).toHaveLength(2);
  expect(outcomes[1]).toEqual(outcomes[0]);
});

it("grants cover the folder they were given in, channel hosts included", async () => {
  await twoFolders(false, async ({ a, b, fixture }) => {
    const { runtime } = fixture;
    const held = (workspaceIdentity: string) =>
      [...runtime.permissions({ profileId: "profile", workspaceIdentity })].toSorted();
    // The install approval covers every folder: B's host holds exactly what A's holds.
    expect(held(a).length).toBeGreaterThan(0);
    expect(held(b)).toEqual(held(a));
    // No folder named means the launch folder.
    expect(runtime.permissions({ profileId: "profile" })).toEqual(
      runtime.permissions({ profileId: "profile", workspaceIdentity: a }),
    );
    // A grant kept to one folder still reaches that folder alone.
    await moveGrants(fixture, a);
    expect(held(a).length).toBeGreaterThan(0);
    expect(held(b)).toEqual([]);
  });
});

it("a launch-folder grant covers a channel host for another folder", async () => {
  await twoFolders(true, async ({ b, fixture }) => {
    // A channel package is one launch-folder host, so a launch-folder grant covers it for B too.
    expect(fixture.runtime.permissions({ profileId: "profile", workspaceIdentity: b })).toContain(
      "channel",
    );
  });
});

it("a grant for another folder does not authorize the launch-folder channel host", async () => {
  await twoFolders(true, async ({ a, b, fixture }) => {
    await moveGrants(fixture, b);
    // A grant for B alone does not authorize the launch-folder host, however it is asked.
    for (const workspaceIdentity of [a, b])
      expect(fixture.runtime.permissions({ profileId: "profile", workspaceIdentity })).toEqual([]);
  });
});

/** Crashes the package's host in a folder until its restart budget is spent and it halts. */
async function exhaust(folder: string, started: Started[]) {
  const latest = () => started.findLast((item) => item.workspace === folder);
  for (let round = 0; round < 4; round++) {
    const before = started.length;
    await latest()?.crash();
    if (round === 3) break;
    // Each recovery restarts the host before the next crash.
    await eventually(() => expect(started.length).toBeGreaterThan(before));
  }
}
const stateOf = (fixture: Fixture) => fixture.management.list().packages[0]?.state;

it("halts a crashing package in one folder only", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    await exhaust(b, started);
    await eventually(() => expect(stateOf(fixture)).toBe("failed"));
    // A's host is untouched: still the one first started, still alive.
    const aHosts = fixture.runtime.hostsOf(a);
    expect(aHosts).toHaveLength(1);
    expect(aHosts[0]?.host).toBe(started.find((item) => item.workspace === a)?.host);
  });
});

it("counts crashes per folder, so two folders' crashes never add up to a halt", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    // Two crashes each: four in all, over the budget of three if they were counted together.
    for (let round = 0; round < 2; round++)
      for (const folder of [a, b]) {
        const before = started.length;
        await started.findLast((item) => item.workspace === folder)?.crash();
        await eventually(() => expect(started.length).toBeGreaterThan(before));
      }
    expect(stateOf(fixture)).not.toBe("failed");
    // The crashed host leaves the list as its replacement arrives.
    await eventually(() => {
      expect(fixture.runtime.hostsOf(a)).toHaveLength(1);
      expect(fixture.runtime.hostsOf(b)).toHaveLength(1);
    });
  });
});

it("releasing one folder keeps another folder's halt", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    await exhaust(a, started);
    await eventually(() => expect(stateOf(fixture)).toBe("failed"));
    const halt = fixture.management.list().packages[0]?.remaining;
    expect(halt?.[0]).toContain("stopped");
    await fixture.runtime.releaseFolder(b);
    // A's halt reason is still what the list reports, not a fallback.
    expect(fixture.management.list().packages[0]?.remaining).toEqual(halt);
  });
});

it("releases one folder's hosts and leaves the other folder and held hosts", async () => {
  const held = new Set<string>();
  await twoFolders(
    false,
    async ({ a, b, started, fixture }) => {
      const { runtime } = fixture;
      const hostA = runtime.hostsOf(a)[0];
      const hostB = runtime.hostsOf(b)[0];
      if (!hostA || !hostB) throw new Error("hosts missing");
      held.add(hostB.instance.instanceId);
      await runtime.releaseFolder(b);
      // A host something holds stays up past the release.
      expect(runtime.hostsOf(b)).toHaveLength(1);
      held.clear();
      await runtime.releaseFolder(b);
      expect(runtime.hostsOf(b)).toEqual([]);
      expect(runtime.hostsOf(a).map(({ host }) => host)).toEqual([hostA.host]);
      expect(started.find((item) => item.host === hostB.host)).toBeDefined();
      expect((await runtime.resources()).length).toBe(1);
    },
    { holdsHost: (instanceId) => held.has(instanceId) },
  );
});

it("releasing one folder keeps another folder's pending restart", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    const before = started.length;
    await started.findLast((item) => item.workspace === a)?.crash();
    // The restart waits a beat before judging which hosts died; B's release lands inside it.
    await fixture.runtime.releaseFolder(b);
    await eventually(() =>
      expect(started.slice(before).map((item) => item.workspace)).toContain(a),
    );
  });
});

it("keeps a host that holds itself up through its folder's release", async () => {
  await twoFolders(false, async ({ b, fixture }) => {
    const { runtime } = fixture;
    const hostB = runtime.hostsOf(b)[0];
    if (!hostB) throw new Error("host missing");
    const holds = vi.spyOn(hostB.host, "holds").mockReturnValue(["relay"]);
    await runtime.releaseFolder(b);
    expect(runtime.hostsOf(b)).toHaveLength(1);
    holds.mockReturnValue([]);
    await runtime.releaseFolder(b);
    expect(runtime.hostsOf(b)).toEqual([]);
  });
});

it("discovers only what the folder's own host owns", async () => {
  await twoFolders(false, async ({ a, b, fixture }) => {
    const { dispatcher } = fixture.runtime;
    const owners = (workspaceIdentity?: string) =>
      dispatcher
        .discover({ profileId: "profile", ...(workspaceIdentity ? { workspaceIdentity } : {}) })
        .map(({ registrationId }) => registrationId);
    const inA = owners(a);
    const inB = owners(b);
    expect(inA.length).toBeGreaterThan(0);
    expect(inB.length).toBe(inA.length);
    expect(inB.filter((id) => inA.includes(id))).toEqual([]);
    expect(owners()).toEqual(inA);
    await fixture.runtime.releaseFolder(b);
    expect(owners(b)).toEqual([]);
  });
});

// What a refresh expects to run agrees with what it starts: a package held back in a folder counts
// as neither running there nor replacing a writer there, so even an explicit refresh keeps a single
// writer (a concurrent one restarts on any explicit refresh).
for (const [name, state, retained] of [
  ["a package", undefined, [true]],
  ["a single-writer package", { schema: 1, concurrentGenerationWrites: false }, [true, false]],
] as const)
  it(`once ${name} is kept to A, a refresh stops its host in B and keeps A's running`, async () => {
    await twoFolders(
      false,
      async ({ a, b, fixture }) => {
        const { runtime } = fixture;
        const ids = (folder: string) =>
          runtime.hostsOf(folder).map(({ instance }) => instance.instanceId);
        const inA = ids(a);
        expect(inA).toHaveLength(1);
        await moveGrants(fixture, a);
        for (const retainUnchangedHosts of retained) {
          await runtime.refresh({ retainUnchangedHosts });
          expect(ids(b)).toEqual([]);
          expect(ids(a)).toEqual(inA);
        }
      },
      state ? { state } : {},
    );
  });

it("a package owed a host in a folder free to run it reads failed while another folder waits on its question", async () => {
  await twoFolders(false, async ({ a, b, fixture }) => {
    const { management, runtime, profiles } = fixture;
    // Kept to A alone, so B waits on the folder question while A may run it.
    await moveGrants(fixture, a);
    const entry = profiles
      .flatMap((profile) => profile.packages)
      .find((item) => item.packageId === "managed");
    if (!entry) throw new Error("profile entry missing");
    entry.enabled = false;
    await runtime.refresh({ retainUnchangedHosts: true });
    expect([...runtime.hostsOf(a), ...runtime.hostsOf(b)]).toEqual([]);
    expect(management.list().packages[0]).toMatchObject({ state: "disabled" });
    // Enabled again before any host starts: A owes one, so the package is not merely held back.
    entry.enabled = true;
    expect(management.list().packages[0]).toMatchObject({
      state: "failed",
      remaining: ["no active host"],
    });
  });
});

it("a channel package kept to one folder waits on the question for its launch-folder host, asked from any folder", async () => {
  await twoFolders(true, async ({ a, b, fixture }) => {
    await moveGrants(fixture, b);
    // Its one host runs in A, which holds nothing, so both folders show A's open question.
    for (const folder of [a, b])
      expect(fixture.runtime.folderPermission("fixture", "managed", folder, "profile")).toEqual({
        folder: b,
        refused: false,
      });
  });
});
