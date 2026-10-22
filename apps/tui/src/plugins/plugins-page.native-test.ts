import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import { c } from "tar";
import { testRender, type ComponentTestRenderer } from "@sytui/testing";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import {
  createPluginRuntime,
  portableContributionMode,
} from "../../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../../packages/runtime/src/service/plugin-management.ts";
import { makePluginFixtureWritable } from "../../../../tests/helpers/plugin-activation.ts";
import { createPluginsPage } from "./plugins-page.tsx";

void test("plugins page installs reviews and approves a local package by keyboard and pointer", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-plugins-ui-")));
  const workspace = join(root, "workspace");
  const source = join(root, "source");
  mkdirSync(workspace);
  mkdirSync(source);
  const manifest = JSON.parse(
    readFileSync(resolve("plugins/notifications/sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const reviewed: PluginManifest = {
    ...manifest,
    identity: { ...manifest.identity, origin: "fixture", id: "managed" },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify([]),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: [],
    hooks: [],
  };
  writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(reviewed));
  writeFileSync(
    join(source, "peer.mjs"),
    readFileSync(resolve("tests/fixtures/protocol-peer/live-peer.mjs")),
  );
  const artifactPath = join(root, "managed.tgz");
  c({ cwd: source, gzip: true, sync: true, file: artifactPath }, [
    "plugin-manifest.json",
    "peer.mjs",
  ]);
  const runtime = createPluginRuntime({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    profiles: () => [
      { profileId: "profile", configRevision: "config", config: {}, permissions: [] },
    ],
    activate() {},
  });
  const management = new PrivatePluginManagement({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    host: runtime.host,
  });
  const page = createPluginsPage({
    peer: {
      listPlugins: async () => management.list(),
      reviewPlugin: (path, digest) => management.review("user", path, digest),
      approvePlugin: (reviewId) => management.approve("user", reviewId),
      updatePlugin: (path, digest) => management.review("user", path, digest),
      removePlugin: (origin, packageId, mode, uninstall) =>
        management.remove(origin, packageId, mode, uninstall),
      setPluginEnabled: (origin, packageId, scope, enabled) =>
        management.setEnabled(origin, packageId, scope, enabled),
    },
    connected: () => true,
    onClose() {},
    invokerId: "90000000",
  });
  let renderer: ComponentTestRenderer | undefined;
  try {
    try {
      renderer = testRender(page.source, {
        viewport: { columns: 100, rows: 40 },
        actions: page.actions,
      });
    } catch (error) {
      assert.fail(inspect(error, { depth: 8 }));
    }
    await page.refresh();
    await renderer.user.idle();
    assert.equal(management.list().packages.length, 0);
    const input = renderer.screen.getByRole("textbox", { name: "Local .tgz path" });
    assert.ok((await renderer.user.clickTarget(input)).ok);
    assert.ok((await renderer.user.fill(artifactPath)).ok);
    assert.ok((await renderer.user.keyboard("Tab")).ok);
    assert.ok((await renderer.user.keyboard("Enter")).ok);
    await renderer.user.idle();
    assert.equal(management.list().packages.length, 0, "Review cannot activate a package");
    const approve = renderer.screen.getByRole("button", { name: "Approve reviewed installation" });
    assert.ok((await renderer.user.clickTarget(approve)).ok);
    await renderer.user.idle();
    assert.equal(management.list().packages.length, 1);
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Disable" })))
        .ok,
    );
    await renderer.user.idle();
    assert.equal(management.list().packages[0]?.enabled, false);
    assert.match(renderer.screen.captureText(), /disabled/u);
    assert.match(renderer.screen.captureText(), /source: project/u);
  } finally {
    renderer?.dispose();
    page.dispose();
    await runtime.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
