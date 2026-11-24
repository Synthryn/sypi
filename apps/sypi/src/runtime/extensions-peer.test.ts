import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { c } from "tar";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeSnapshot,
} from "../../../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../../../../tests/helpers/plugin-activation.ts";
import { peerExtensions, type ExtensionPolicy } from "./extensions-peer.ts";
import type { ExtensionsSource } from "./extensions.ts";
import { findCheckout, readArchive, type Checkout } from "./extensions-artifact.ts";
import { openPluginSurface, type PluginSurface } from "./plugins.ts";

const ROOT = new URL("../../../../", import.meta.url);
const POLICY: ExtensionPolicy = {
  enableScope: "project",
  settleMode: "drain",
  purgeOnRemove: false,
};

const contributions: ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "ping",
    name: "ping",
    description: "Ping the clock",
    placement: { surface: "command-palette", position: 0 },
    handler: { id: "ping", inputContract: "json-v1", outputContract: "json-v1" },
  },
  {
    kind: "component",
    contributionId: "tick",
    placement: { slot: "bottom", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "tick" },
    root: { kind: "text", nodeId: "tick", text: "12:34 tick" },
  },
];
const tool: Extract<ContributionDescriptor, { kind: "tool" }> = {
  kind: "tool",
  contributionId: "clock-now",
  description: "Read the clock",
  handler: { id: "clock-now", inputContract: "now-in", outputContract: "now-out" },
  inputSchemaRevision: "now-in",
  outputSchemaRevision: "now-out",
  inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: { now: { type: "string" } },
    required: ["now"],
    additionalProperties: false,
  },
  consent: { family: "plugin", capability: "tool.invoke" },
};

/** A real package archive: a manifest, the live test peer that publishes `contributions`, and nothing else. */
function buildPackage(
  root: string,
  version: string,
): { archive: string; manifest: PluginManifest } {
  const source = join(root, `src-${version}`);
  mkdirSync(source);
  const base = JSON.parse(
    readFileSync(new URL("plugins/notifications/sypi-plugin.json", ROOT), "utf8"),
  ) as PluginManifest;
  const published = [...contributions, tool];
  const manifest: PluginManifest = {
    ...base,
    identity: { ...base.identity, origin: "fixture", id: "clock", version },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify(published),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: [{ id: "ping", name: "ping", description: "Ping the clock" }],
    tools: [tool],
    hooks: [],
    ui: { portable: true, surfaces: ["bottom", "command-palette"] },
  };
  writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(manifest));
  writeFileSync(
    join(source, "peer.mjs"),
    readFileSync(new URL("tests/fixtures/protocol-peer/live-peer.mjs", ROOT)),
  );
  const archive = join(root, `clock-${version}.tgz`);
  c({ cwd: source, gzip: true, sync: true, file: archive }, ["plugin-manifest.json", "peer.mjs"]);
  return { archive, manifest };
}
const packageArchive = (root: string, version: string): string =>
  buildPackage(root, version).archive;

interface World {
  readonly source: ExtensionsSource;
  readonly surface: PluginSurface;
  readonly plugins: PluginManagementPeer;
  readonly root: string;
}
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A real in-process runtime with a profile, and the client side the extension manager is built on. */
async function world(
  checkout?: (root: string) => Checkout | undefined,
  policy: () => ExtensionPolicy = () => POLICY,
  refresh?: () => Promise<void>,
): Promise<World> {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-ext-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "extensions",
  });
  cleanups.push(async () => {
    await connection.close();
    await application.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  });
  let sequence = 0;
  const call = async (method: string, params: ControlObject): Promise<ControlObject> => {
    const reply = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `ext-${++sequence}`, params)),
    );
    if (reply.kind !== "response" || !("result" in reply)) throw new Error(JSON.stringify(reply));
    return reply.result as ControlObject;
  };
  const opened = (await call("client.runtime.open", {})) as unknown as PrivateRuntimeSnapshot;
  const profileId = ((opened as unknown as ControlObject)["profile"] as ControlObject)[
    "id"
  ] as string;
  const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
  if (replay.status !== "applied") throw new Error("runtime snapshot unavailable");
  const plugins = createPluginClient(connection, portableContributionMode);
  const surface = await openPluginSurface(plugins, replay.projection.identity, () => profileId);
  cleanups.push(() => surface.close());
  const source = peerExtensions({
    plugins,
    contributions: surface.contributions,
    checkout: checkout?.(root),
    policy,
    ...(refresh === undefined ? {} : { refresh }),
  });
  return { source, surface, plugins, root };
}

const toolNames = (surface: PluginSurface): string[] =>
  surface.contributions
    .records()
    .flatMap(({ descriptor }) => (descriptor.kind === "tool" ? [descriptor.contributionId] : []));
const installedClock = async (source: ExtensionsSource) => {
  const listing = await source.list();
  return listing.ok ? listing.installed.find((item) => item.id === "clock") : undefined;
};

describe("extension manager over a real runtime", () => {
  it("installing activates the package, its surfaces appear live, and removal reverses it", async () => {
    const { source, surface, root } = await world();
    const archive = packageArchive(root, "1.0.0");
    expect(await installedClock(source)).toBeUndefined();

    const reviewed = await source.review({ kind: "path", path: archive });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    const { details, fetch } = reviewed.review;
    expect(details).toMatchObject({
      id: "clock",
      permissions: { mode: "required" },
      program: expect.stringContaining("peer.mjs"),
      commands: [{ name: "ping" }],
      tools: [{ name: "clock-now", description: "Read the clock" }],
      files: ["peer.mjs", "plugin-manifest.json"],
    });
    expect(fetch).toMatchObject({ from: archive });
    expect(fetch?.sha256).toBe(
      `sha256:${createHash("sha256").update(readFileSync(archive)).digest("hex")}`,
    );
    // A review changes nothing: no package, no tool.
    expect(await installedClock(source)).toBeUndefined();
    expect(toolNames(surface)).toEqual([]);

    expect(await source.install(reviewed.review.token)).toEqual({ ok: true });
    await vi.waitFor(async () => {
      expect(await installedClock(source)).toMatchObject({
        enabled: true,
        surfaces: {
          statusSegments: [{ id: "tick", text: "12:34 tick" }],
          actions: [{ id: "ping", command: "ping" }],
        },
      });
    });
    expect(toolNames(surface)).toEqual(["clock-now"]);

    expect(await source.setEnabled("clock", false)).toEqual({ ok: true });
    await vi.waitFor(() => expect(toolNames(surface)).toEqual([]));
    expect(await installedClock(source)).toMatchObject({
      enabled: false,
      surfaces: { statusSegments: [] },
    });
    expect(await source.setEnabled("clock", true)).toEqual({ ok: true });
    await vi.waitFor(() => expect(toolNames(surface)).toEqual(["clock-now"]));

    expect(await source.remove("clock")).toEqual({ ok: true });
    await vi.waitFor(() => expect(toolNames(surface)).toEqual([]));
    expect(await installedClock(source)).toBeUndefined();
  }, 30000);

  it("tells the connection after each change that went through, so the next send uses the new revision", async () => {
    const refreshed = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const { source, root } = await world(undefined, undefined, refreshed);
    const reviewed = await source.review({ kind: "path", path: packageArchive(root, "1.0.0") });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    expect((await source.install("not-a-review")).ok).toBe(false);
    expect(refreshed).not.toHaveBeenCalled();
    expect(await source.install(reviewed.review.token)).toEqual({ ok: true });
    expect(await source.setEnabled("clock", false)).toEqual({ ok: true });
    expect(refreshed).toHaveBeenCalledTimes(2);
    expect((await source.setEnabled("nothing-here", true)).ok).toBe(false);
    expect(refreshed).toHaveBeenCalledTimes(2);
  }, 30000);

  it("applies the person's enable scope", async () => {
    let policy: ExtensionPolicy = POLICY;
    const { source, plugins, root } = await world(undefined, () => policy);
    const reviewed = await source.review({ kind: "path", path: packageArchive(root, "1.0.0") });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    await source.install(reviewed.review.token);
    const scopes = async () => {
      const [item] = (await plugins.listPlugins()).packages;
      return { global: item?.global, project: item?.project };
    };
    await source.setEnabled("clock", false);
    expect(await scopes()).toEqual({ global: null, project: false });
    policy = { ...POLICY, enableScope: "global" };
    await source.setEnabled("clock", false);
    expect(await scopes()).toEqual({ global: false, project: false });
  }, 30000);

  it("refuses a review token that was already used or that the runtime no longer knows", async () => {
    const { source, plugins, root } = await world();
    const archive = packageArchive(root, "1.0.0");
    const reviewed = await source.review({ kind: "path", path: archive });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    expect(await source.install("not-a-review")).toMatchObject({ ok: false });
    expect(await source.install(reviewed.review.token)).toEqual({ ok: true });
    expect(await source.install(reviewed.review.token)).toMatchObject({ ok: false });
    await expect(plugins.approvePlugin(reviewed.review.token)).rejects.toThrow(Error);
  }, 30000);

  it("refuses an archive whose bytes changed after the review, and installs nothing", async () => {
    const { source, root } = await world();
    const archive = packageArchive(root, "1.0.0");
    const reviewed = await source.review({ kind: "path", path: archive });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    const other = packageArchive(root, "1.0.1");
    writeFileSync(archive, readFileSync(other));
    const result = await source.install(reviewed.review.token);
    expect(result.ok).toBe(false);
    expect(await installedClock(source)).toBeUndefined();
  }, 30000);

  it("an update is reviewed against the installed version and replaces it", async () => {
    const { source, root } = await world();
    const first = await source.review({ kind: "path", path: packageArchive(root, "1.0.0") });
    if (!first.ok) throw new Error(first.reason);
    expect(first.review.installedVersion).toBeUndefined();
    await source.install(first.review.token);
    const next = await source.review({ kind: "path", path: packageArchive(root, "1.0.1") });
    if (!next.ok) throw new Error(next.reason);
    expect(next.review).toMatchObject({ installedVersion: "1.0.0", details: { version: "1.0.1" } });
    expect(await source.install(next.review.token)).toEqual({ ok: true });
    expect(await installedClock(source)).toMatchObject({ version: "1.0.1" });
  }, 30000);
});

/** A checkout whose catalog pins the clock package (built where the catalog build puts it unless `built` is false). */
function pinnedCheckout(options: { built: boolean; pin?: string }): Promise<World> {
  return world((root) => {
    const checkout = join(root, "checkout");
    mkdirSync(join(checkout, "catalog"), { recursive: true });
    mkdirSync(join(checkout, ".cache", "catalog"), { recursive: true });
    const { archive, manifest } = buildPackage(root, "1.0.0");
    if (options.built) {
      writeFileSync(
        join(checkout, ".cache", "catalog", "sypi-clock-1.0.0.tgz"),
        readFileSync(archive),
      );
    }
    writeFileSync(
      join(checkout, "catalog", "packages.json"),
      JSON.stringify({
        schemaVersion: 1,
        revision: 1,
        packages: [
          {
            id: "clock",
            origin: "fixture",
            version: "1.0.0",
            provenance: "official",
            description: "Shows the time",
            source: "https://example.com/commit/abc/plugins/clock",
            manifestSha256: `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`,
            artifactSha256: options.pin ?? readArchive(archive).sha256,
          },
        ],
      }),
    );
    return findCheckout(checkout);
  });
}

describe("extension catalog", () => {
  it("offers the catalog's packages and reviews one from the archive the checkout built, showing its pin", async () => {
    const { source } = await pinnedCheckout({ built: true });
    expect(await source.list()).toMatchObject({
      ok: true,
      offers: [{ id: "clock", version: "1.0.0", description: "Shows the time" }],
    });
    const reviewed = await source.review({ kind: "catalog", id: "clock" });
    if (!reviewed.ok) throw new Error(reviewed.reason);
    expect(reviewed.review.fetch?.pinned).toBe(reviewed.review.fetch?.sha256);
    expect(reviewed.review.details.description).toBe("Shows the time");
    expect(await source.install(reviewed.review.token)).toEqual({ ok: true });
    await vi.waitFor(async () =>
      expect(await installedClock(source)).toMatchObject({
        source: { kind: "catalog", id: "clock" },
      }),
    );
  }, 30000);

  it("refuses an archive that does not match the digest the catalog pins", async () => {
    const { source } = await pinnedCheckout({ built: true, pin: `sha256:${"1".repeat(64)}` });
    expect(await source.review({ kind: "catalog", id: "clock" })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("pins"),
    });
  }, 30000);

  it("never downloads: a catalog package that is not built here is refused with what to run", async () => {
    const { source } = await pinnedCheckout({ built: false });
    expect(await source.review({ kind: "catalog", id: "clock" })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("nothing is downloaded"),
    });
  }, 30000);

  it("reviews a package folder of a checkout that holds its archive", async () => {
    const { source, root } = await world();
    const folder = join(root, "plugins", "clock");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "sypi-clock-1.0.0.tgz"),
      readFileSync(packageArchive(root, "1.0.0")),
    );
    expect(await source.review({ kind: "path", path: folder })).toMatchObject({
      ok: true,
      review: { details: { id: "clock" } },
    });
    expect(await source.review({ kind: "path", path: join(root, "workspace") })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("no packaged archive"),
    });
  }, 30000);
});
