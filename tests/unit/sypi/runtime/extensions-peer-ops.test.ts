import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { describe, expect, it, afterAll } from "vitest";
import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import { peerExtensions } from "../../../../apps/sypi/src/runtime/extensions-peer.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const MANIFEST = {
  identity: { origin: "local:clock", id: "clock", version: "1.0.0" },
  entry: { kind: "declarative" },
  permissionMode: "inherit-profile",
  requestedCapabilities: [],
  commands: [],
  tools: [],
  ui: { portable: true, surfaces: [] },
};

/** What the runtime lists for one installed package. */
const installed = (extra: Record<string, unknown>) => ({
  generation: "g",
  packages: [
    {
      binding: { manifest: MANIFEST },
      label: "label",
      enabled: true,
      state: "active",
      remaining: [],
      stateData: { namespaces: [{ profileId: "work", namespace: "notes" }], unattributed: true },
      source: "project",
      global: null,
      project: null,
      ...extra,
    },
  ],
});

function open(
  list: unknown,
  registry: unknown = { status: "unavailable", scope: "active-plugin-commands" },
) {
  const calls: unknown[][] = [];
  const plugins = {
    listPlugins: () => Promise.resolve(list),
    reviewPlugin: () =>
      Promise.resolve({
        reviewId: "rev",
        label: "label",
        binding: { manifest: MANIFEST },
        registry,
      }),
    settlePluginUpdate: (...args: unknown[]) => {
      calls.push(["settle", ...args]);
      return Promise.resolve(list);
    },
    removePlugin: (...args: unknown[]) => {
      calls.push(["remove", ...args]);
      return Promise.resolve({ status: "removed", remaining: [] });
    },
  } as unknown as PluginManagementPeer;
  const source = peerExtensions({
    plugins,
    contributions: { records: () => [], subscribe: () => () => undefined },
    checkout: undefined,
    policy: () => ({ enableScope: "project", settleMode: "drain", purgeOnRemove: false }),
  });
  return { source, calls };
}

describe("extensions over the runtime's plugin installer", () => {
  it("lists an update's progress and where a package keeps its data", async () => {
    const { source } = open(installed({ update: { state: "draining", runs: 2, writers: 1 } }));
    const listing = await source.list();
    expect(listing.ok && listing.installed[0]).toMatchObject({
      update: { state: "draining", runs: 2, writers: 1 },
      data: { namespaces: [{ profile: "work", namespace: "notes" }], unattributed: true },
    });
  });

  it("settles an update's old work by the mode the person picked", async () => {
    const { source, calls } = open(installed({}));
    expect(await source.settleUpdate?.("clock", "cancel")).toEqual({ ok: true });
    expect(calls).toEqual([["settle", "local:clock", "clock", "cancel"]]);
    expect(await source.settleUpdate?.("missing", "drain")).toEqual({
      ok: false,
      reason: "that extension is not installed",
    });
  });

  it("removes the package of the named origin when two share an id", async () => {
    const [mine] = installed({}).packages;
    const other = {
      ...mine,
      binding: {
        manifest: { ...MANIFEST, identity: { ...MANIFEST.identity, origin: "local:other" } },
      },
    };
    const { source, calls } = open({ generation: "g", packages: [mine, other] });
    await source.remove("clock", { origin: "local:other" });
    expect(calls).toEqual([["remove", "local:other", "clock", "drain", true, false]]);
  });

  it("deletes package data only when asked, else follows the person's default", async () => {
    const { source, calls } = open(installed({}));
    await source.remove("clock");
    await source.remove("clock", { purge: true });
    expect(calls).toEqual([
      ["remove", "local:clock", "clock", "drain", true, false],
      ["remove", "local:clock", "clock", "drain", true, true],
    ]);
  });
});

/** A real, tiny package archive on disk: the review reads and hashes it. */
const archive = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-collision-"));
  temporaryRoots.push(dir);
  mkdirSync(join(dir, "pkg"));
  writeFileSync(join(dir, "pkg", "plugin-manifest.json"), "{}");
  createSync({ gzip: true, cwd: join(dir, "pkg"), file: join(dir, "clock.tgz") }, [
    "plugin-manifest.json",
  ]);
  return join(dir, "clock.tgz");
};

describe("review of command collisions", () => {
  it("carries what the runtime observed about names the package shares with active commands", async () => {
    const { source } = open(installed({}), {
      status: "observed",
      scope: "active-plugin-commands",
      collisions: [
        {
          profileId: "work",
          name: "status",
          owners: [
            { origin: "fixture", packageId: "neighbor", contributionId: "status" },
            { origin: "fixture", packageId: "other", contributionId: "status" },
          ],
        },
      ],
    });
    const result = await source.review({ kind: "path", path: archive() });
    expect(result.ok && result.review.collisions).toEqual([
      {
        profile: "work",
        name: "status",
        owners: ["fixture/neighbor:status", "fixture/other:status"],
      },
    ]);
  });

  it("says nothing of collisions when the runtime could not look", async () => {
    const { source } = open(installed({}));
    const result = await source.review({ kind: "path", path: archive() });
    expect(result.ok && result.review.collisions).toBeUndefined();
  });
});
