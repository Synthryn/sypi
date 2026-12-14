import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { processPlacement } from "../../../../packages/runtime/src/plugins/placement.ts";
import { parseManifest } from "../../../../packages/runtime/src/plugins/manifest-parse.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";

const base = parseManifest(
  JSON.parse(
    readFileSync(
      new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
      "utf8",
    ),
  ),
);
const channelManifest: Partial<PluginManifest> = {
  channels: [{ id: "chat", label: "Chat", hosts: ["127.0.0.1"] }],
  settings: [
    ...(base.settings ?? []),
    { id: "chatSenders", kind: "text", label: "Who may message" },
    { id: "chatApprovers", kind: "text", label: "Who may approve" },
  ],
  requestedCapabilities: [...base.requestedCapabilities, "channel"],
};

type Fixture = Parameters<Parameters<typeof managedFixture>[0]>[0];
type Started = {
  workspace: string | undefined;
  host: ProcessPluginHost;
  /** Kills the worker process, as a crash does. */
  crash(): Promise<unknown>;
};

/** The fixture workspace (A) plus a second folder (B); every worker start is recorded. */
async function twoFolders(
  channel: boolean,
  check: (ctx: { a: string; b: string; started: Started[]; fixture: Fixture }) => Promise<void>,
  {
    hostedIn,
    state,
    ...options
  }: {
    holdsHost?: (instanceId: string) => boolean;
    /** The one folder whose windows show the profiles. */
    hostedIn?: (b: string) => string;
    /** The channel package's state declaration: a separate package, so installing it migrates nothing. */
    state?: PluginManifest["state"];
  } = {},
) {
  const b = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-b-")));
  const started: Started[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  const spy = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const placement = input.placement ?? processPlacement;
    let stop: (() => Promise<unknown>) | undefined;
    const host = await real({
      ...input,
      placement: {
        start(launch) {
          const session = placement.start(launch);
          stop = () => session.stop();
          return session;
        },
      },
    });
    started.push({
      workspace: input.env?.["SYPI_PLUGIN_WORKSPACE"],
      host,
      crash: async () => stop?.(),
    });
    return host;
  });
  try {
    await managedFixture(
      async (fixture) => {
        fixture.hosting.only = new Set(["profile"]);
        if (hostedIn) fixture.hosting.folder = hostedIn(b);
        if (state)
          for (const profile of fixture.profiles)
            profile.packages.push({ origin: "fixture", packageId: "writer", enabled: true });
        const artifact = channel
          ? fixture.replacement(state ? "writer" : "managed", state, "0.1.1", channelManifest)
          : fixture;
        const { management } = fixture;
        await management.approve(
          "user",
          (await management.review("user", artifact.artifactPath, artifact.sha256)).reviewId,
          "profile",
        );
        await check({ a: fixture.workspace, b, started, fixture });
      },
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      undefined,
      { ...options, folders: () => [{ identity: b, root: b }] },
    );
  } finally {
    spy.mockRestore();
    rmSync(b, { recursive: true, force: true });
  }
}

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

const workspaces = (started: Started[]) =>
  started.map((item) => item.workspace).toSorted((x, y) => (x ?? "").localeCompare(y ?? ""));

it("runs one host per folder, each told its own workspace (T-a)", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    expect(workspaces(started)).toEqual([a, b].toSorted((x, y) => x.localeCompare(y)));
    const live = [...fixture.runtime.hostsOf(a), ...fixture.runtime.hostsOf(b)];
    expect(live).toHaveLength(2);
    expect(new Set(live.map(({ instance }) => instance.instanceId)).size).toBe(2);
    expect(fixture.runtime.hostsOf(b).map(({ instance }) => instance.profileId)).toEqual([
      "profile",
    ]);
  });
}, 60000);

it("keeps one launch-folder host for a channel package however many folders run (T-b)", async () => {
  await twoFolders(true, async ({ a, b, started, fixture }) => {
    expect(workspaces(started)).toEqual([a]);
    expect(fixture.runtime.hostsOf(a)).toHaveLength(1);
    expect(fixture.runtime.hostsOf(b)).toEqual([]);
  });
}, 60000);

it("starts a channel package's launch-folder host for a profile shown only in B, until B lets go (T-b2)", async () => {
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
}, 60000);

it("keeps a single-writer channel host while only B shows its profile as another plugin starts and stops (T-b3)", async () => {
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
}, 60000);

// An explicit refresh restarts concurrent writers and keeps a single writer, wherever its profile shows.
for (const [name, state, restarts] of [
  ["restarts a channel host", undefined, true],
  ["keeps a single-writer channel host", { schema: 1, concurrentGenerationWrites: false }, false],
] as const)
  it(`an explicit refresh ${name} whose profile only B shows, as in the launch folder (T-b4)`, async () => {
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
  }, 60000);

it("a fenced single-writer channel host refreshes the same whichever folder shows its profile (T-b5b)", async () => {
  const outcomes: unknown[] = [];
  for (const hostedIn of [undefined, (b: string) => b])
    await twoFolders(
      true,
      async ({ a, fixture }) => {
        const { runtime } = fixture;
        const [before] = runtime.hostsOf(a);
        expect(before?.instance.profileId).toBe("profile");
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
}, 60000);

it("grants cover the folder they were given in, channel hosts included (T-c)", async () => {
  await twoFolders(false, async ({ a, b, fixture }) => {
    const { runtime } = fixture;
    // The approval granted the launch folder only: B's host holds nothing, A's holds its capabilities.
    expect(
      runtime.permissions({ profileId: "profile", workspaceIdentity: a }).length,
    ).toBeGreaterThan(0);
    expect(runtime.permissions({ profileId: "profile", workspaceIdentity: b })).toEqual([]);
    // No folder named means the launch folder.
    expect(runtime.permissions({ profileId: "profile" })).toEqual(
      runtime.permissions({ profileId: "profile", workspaceIdentity: a }),
    );
  });
  await twoFolders(true, async ({ b, fixture }) => {
    // A channel package is one launch-folder host, so a launch-folder grant covers it for B too.
    expect(fixture.runtime.permissions({ profileId: "profile", workspaceIdentity: b })).toContain(
      "channel",
    );
  });
  await twoFolders(true, async ({ a, b, fixture }) => {
    await moveGrants(fixture, b);
    // A grant for B alone does not authorize the launch-folder host, however it is asked.
    for (const workspaceIdentity of [a, b])
      expect(fixture.runtime.permissions({ profileId: "profile", workspaceIdentity })).toEqual([]);
  });
}, 180000);

/** Crashes the package's host in a folder until its restart budget is spent and it halts. */
async function exhaust(folder: string, started: Started[]) {
  const latest = () => started.findLast((item) => item.workspace === folder);
  for (let round = 0; round < 4; round++) {
    const before = started.length;
    await latest()?.crash();
    if (round === 3) break;
    // Each recovery restarts the host before the next crash.
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(before), { timeout: 10000 });
  }
}
const stateOf = (fixture: Fixture) => fixture.management.list().packages[0]?.state;

it("halts a crashing package in one folder only (T-d)", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    await exhaust(b, started);
    await vi.waitFor(() => expect(stateOf(fixture)).toBe("failed"), { timeout: 10000 });
    // A's host is untouched: still the one first started, still alive.
    const aHosts = fixture.runtime.hostsOf(a);
    expect(aHosts).toHaveLength(1);
    expect(aHosts[0]?.host).toBe(started.find((item) => item.workspace === a)?.host);
  });
}, 120000);

it("counts crashes per folder, so two folders' crashes never add up to a halt (T-i)", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    // Two crashes each: four in all, over the budget of three if they were counted together.
    for (let round = 0; round < 2; round++)
      for (const folder of [a, b]) {
        const before = started.length;
        await started.findLast((item) => item.workspace === folder)?.crash();
        await vi.waitFor(() => expect(started.length).toBeGreaterThan(before), { timeout: 10000 });
      }
    expect(stateOf(fixture)).not.toBe("failed");
    // The crashed host leaves the list as its replacement arrives.
    await vi.waitFor(() => {
      expect(fixture.runtime.hostsOf(a)).toHaveLength(1);
      expect(fixture.runtime.hostsOf(b)).toHaveLength(1);
    });
  });
}, 60000);

it("releasing one folder keeps another folder's halt (T-g)", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    await exhaust(a, started);
    await vi.waitFor(() => expect(stateOf(fixture)).toBe("failed"), { timeout: 10000 });
    const halt = fixture.management.list().packages[0]?.remaining;
    expect(halt?.[0]).toContain("stopped");
    await fixture.runtime.releaseFolder(b);
    // A's halt reason is still what the list reports, not a fallback.
    expect(fixture.management.list().packages[0]?.remaining).toEqual(halt);
  });
}, 120000);

it("releases one folder's hosts and leaves the other folder and held hosts (T-e)", async () => {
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
}, 60000);

it("releasing one folder keeps another folder's pending restart (T-j)", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    const before = started.length;
    await started.findLast((item) => item.workspace === a)?.crash();
    // The restart waits a beat before judging which hosts died; B's release lands inside it.
    await fixture.runtime.releaseFolder(b);
    await vi.waitFor(
      () => expect(started.slice(before).map((item) => item.workspace)).toContain(a),
      { timeout: 10000 },
    );
  });
}, 60000);

it("keeps a host that holds itself up through its folder's release (T-h)", async () => {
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
}, 60000);

it("discovers only what the folder's own host owns (T-f)", async () => {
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
}, 60000);
