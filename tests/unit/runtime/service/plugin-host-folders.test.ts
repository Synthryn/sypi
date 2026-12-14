import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";

const crash = (host: ProcessPluginHost) =>
  (host as unknown as { session: { stop(): Promise<unknown> } }).session.stop();

const base = JSON.parse(
  readFileSync(
    new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
    "utf8",
  ),
) as PluginManifest;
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
type Started = { workspace: string | undefined; host: ProcessPluginHost };

/** The fixture workspace (A) plus a second folder (B); every worker start is recorded. */
async function twoFolders(
  channel: boolean,
  check: (ctx: { a: string; b: string; started: Started[]; fixture: Fixture }) => Promise<void>,
  options: { holdsHost?: (instanceId: string) => boolean } = {},
) {
  const b = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-b-")));
  const started: Started[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  const spy = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const host = await real(input);
    started.push({ workspace: input.env?.["SYPI_PLUGIN_WORKSPACE"], host });
    return host;
  });
  try {
    await managedFixture(
      async (fixture) => {
        fixture.hosting.only = new Set(["profile"]);
        const artifact = channel
          ? fixture.replacement("managed", undefined, "0.1.1", channelManifest)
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

it("grants cover the folder they were given in, channel hosts included (T-c)", async () => {
  await twoFolders(false, async ({ a, b, fixture }) => {
    const { runtime } = fixture;
    // The approval granted the launch folder only: B's host holds nothing, A's holds its capabilities.
    expect(
      runtime.permissions({ profileId: "profile", workspaceIdentity: a }).length,
    ).toBeGreaterThan(0);
    expect(runtime.permissions({ profileId: "profile", workspaceIdentity: b })).toEqual([]);
  });
  await twoFolders(true, async ({ b, fixture }) => {
    // A channel package is one launch-folder host, so a launch-folder grant covers it for B too.
    expect(fixture.runtime.permissions({ profileId: "profile", workspaceIdentity: b })).toContain(
      "channel",
    );
  });
}, 120000);

it("halts a crashing package in one folder only (T-d)", async () => {
  await twoFolders(false, async ({ a, b, started, fixture }) => {
    const inB = started.find((item) => item.workspace === b)?.host;
    if (!inB) throw new Error("no host in B");
    // Three crashes in B exhaust its budget; each recovery restarts the host before the next.
    let current = inB;
    for (let round = 0; round < 4; round++) {
      const before = started.length;
      await crash(current);
      if (round === 3) break;
      await vi.waitFor(() => expect(started.length).toBeGreaterThan(before), { timeout: 10000 });
      current = started.findLast((item) => item.workspace === b)?.host ?? current;
    }
    await vi.waitFor(() => expect(fixture.management.list().packages[0]?.state).toBe("failed"), {
      timeout: 10000,
    });
    // A's host is untouched: still the one first started, still alive.
    const aHosts = fixture.runtime.hostsOf(a);
    expect(aHosts).toHaveLength(1);
    expect(aHosts[0]?.host).toBe(started.find((item) => item.workspace === a)?.host);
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
