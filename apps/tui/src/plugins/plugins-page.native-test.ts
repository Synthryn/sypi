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
import type { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PrivatePluginManagement } from "../../../../packages/runtime/src/service/plugin-management.ts";
import { makePluginFixtureWritable } from "../../../../tests/helpers/plugin-activation.ts";
import { createPluginsPage, type PluginsPage } from "./plugins-page.tsx";

interface Fixture {
  page: PluginsPage;
  renderer: ComponentTestRenderer;
  management: PrivatePluginManagement;
  generations: PluginGenerationRegistry;
  artifactPath: string;
}
async function fixture(check: (input: Fixture) => Promise<void>) {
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
      updatePlugin: (path, digest) => management.review("user", path, digest),
      approvePlugin: (reviewId) => management.approve("user", reviewId),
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
    renderer = testRender(page.source, {
      viewport: { columns: 100, rows: 40 },
      actions: page.actions,
    });
    await page.refresh();
    await renderer.user.idle();
    await check({ page, renderer, management, generations: runtime.generations, artifactPath });
  } finally {
    renderer?.dispose();
    page.dispose();
    await runtime.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}
async function click(renderer: ComponentTestRenderer, name: string) {
  const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
  assert.ok(receipt.ok, inspect(receipt, { depth: 5 }));
  await renderer.user.idle();
}
async function reviewLocal({ renderer, artifactPath }: Fixture) {
  assert.ok(
    (
      await renderer.user.clickTarget(
        renderer.screen.getByRole("textbox", { name: "Local .tgz path" }),
      )
    ).ok,
  );
  assert.ok((await renderer.user.fill(artifactPath)).ok);
  assert.ok((await renderer.user.keyboard("Tab")).ok);
  assert.ok((await renderer.user.keyboard("Enter")).ok);
  await renderer.user.idle();
}
void test("plugins page installs reviews and approves a local package by keyboard and pointer", async () => {
  await fixture(async (input) => {
    const { management, renderer } = input;
    await reviewLocal(input);
    assert.equal(management.list().packages.length, 0, "Review cannot activate a package");
    await click(renderer, "Approve reviewed installation");
    assert.equal(management.list().packages[0]?.state, "active");
    assert.match(renderer.screen.captureText(), /Origin: fixture/u);
    assert.match(renderer.screen.captureText(), /Artifact digest: sha256:/u);
    assert.match(renderer.screen.captureText(), /Generation:/u);
    await click(renderer, "Review local .tgz / update");
    assert.equal(
      management.list().packages.length,
      1,
      "Update review preserves the installed generation",
    );
    await click(renderer, "Discard review");
  });
});
void test("install review shows full access unsigned label permissions and impact", async () => {
  await fixture(async (input) => {
    await reviewLocal(input);
    const { renderer, management } = input;
    const text = renderer.screen.captureText();
    assert.match(text, /Full user access.*unsigned/u);
    assert.match(text, /Permissions:.*state.read/u);
    // Scrolling is a real native interaction, not an invocation of a test-only render path.
    const detail = renderer.screen.getByRole("region", {
      name: "Plugin details and installation review",
    });
    assert.ok(detail);
    assert.ok(detail.nodeId);
    for (let index = 0; index < 8 && renderer.screen.queryFocused() !== detail.nodeId; index++) {
      assert.ok((await renderer.user.keyboard("Tab")).ok);
      await renderer.user.idle();
    }
    renderer.screen.assertFocus(detail.nodeId);
    const paragraphs: string[] = [text];
    for (let index = 0; index < 6; index++) {
      assert.ok((await renderer.user.keyboard("PageDown")).ok);
      paragraphs.push(renderer.screen.captureText());
    }
    assert.match(paragraphs.join("\n"), /Context bytes: measured/u);
    assert.match(paragraphs.join("\n").replaceAll("\n", ""), /External overhead is unknown/u);
    assert.equal(management.list().packages.length, 0);
    await click(renderer, "Discard review");
    assert.equal(management.list().packages.length, 0);
  });
});
void test("disable and remove report truthful states", async () => {
  await fixture(async (input) => {
    const { renderer, management, generations } = input;
    await reviewLocal(input);
    await click(renderer, "Approve reviewed installation");
    await click(renderer, "Disable");
    assert.equal(management.list().packages[0]?.enabled, false);
    assert.equal(management.list().packages[0]?.state, "disabled");
    assert.match(renderer.screen.captureText(), /source: project/u);
    await click(renderer, "Enable");
    assert.equal(management.list().packages[0]?.state, "active");
    const lease = generations.acquire(
      management.list().generation,
      "resource",
      "native retained work",
    );
    try {
      await click(renderer, "Remove package");
      assert.equal(management.list().packages.length, 1, "Remove requires confirmation");
      await click(renderer, "Confirm remove (drain)");
      assert.equal(management.list().packages[0]?.state, "removal-incomplete");
      assert.ok(management.list().packages[0]?.remaining.length);
      assert.match(renderer.screen.captureText(), /Removal incomplete:.*generation lease/u);
    } finally {
      lease.release();
    }
    await click(renderer, "Removal mode: drain");
    await click(renderer, "Remove package");
    await click(renderer, "Confirm remove (cancel)");
    assert.equal(management.list().packages.length, 0);
    assert.match(renderer.screen.captureText(), /Package removed/u);
  });
});
