import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import { c } from "tar";
import type { ReactRoot } from "@sytui/react";
import type { ComponentTestRenderer } from "@sytui/testing";
import {
  dispatchStale,
  liveCommandId,
  mountView,
  mountedAction,
} from "../../../../tests/helpers/action-spy.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { createPluginRuntime } from "../../../../packages/runtime/src/plugins/runtime.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PrivatePluginManagement } from "../../../../packages/runtime/src/service/plugin-management.ts";
import { makePluginFixtureWritable } from "../../../../tests/helpers/plugin-activation.ts";
import { createPluginsPage, type PluginsPage } from "./plugins-page.tsx";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { PrivateEffectState } from "../../../../packages/runtime/src/plugins/effects.ts";

interface Fixture {
  page: PluginsPage;
  renderer: ComponentTestRenderer;
  registry: ReactRoot["actionRegistry"];
  management: PrivatePluginManagement;
  generations: PluginGenerationRegistry;
  artifactPath: string;
  state: PrivateEffectState;
  closeCount(): number;
  hosted: { reads: number; refreshes: number; signal?: AbortSignal; hang: boolean };
}
async function fixture(
  check: (input: Fixture) => Promise<void>,
  provenance?: "official" | "community" | "hosted",
  collision = false,
) {
  const hosted: Fixture["hosted"] = { reads: 0, refreshes: 0, hang: false };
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
        JSON.stringify(
          collision
            ? [
                {
                  kind: "command",
                  contributionId: "status",
                  name: "status",
                  description: "Status",
                  placement: { surface: "command-palette", position: 0 },
                  handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
                },
              ]
            : [],
        ),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: collision ? [{ id: "status", name: "status", description: "Status" }] : [],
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
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const journal = await openJournal(join(root, "state", "journal.sqlite"));
  const runtime = createPluginRuntime({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    grants: journal.grants,
    purgeProfiles: () => ["profile"],
    profiles: () => [
      {
        profileId: "profile",
        configRevision: "config",
        config: {},
        permissions: [],
        packages: [
          { origin: "fixture", packageId: "managed", enabled: true },
          ...(collision ? [{ origin: "fixture", packageId: "neighbor", enabled: true }] : []),
        ],
      },
    ],
    activate() {},
  });
  const management = new PrivatePluginManagement({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    host: runtime.host,
  });
  let closeCount = 0;
  let page: PluginsPage | undefined;
  let renderer: ComponentTestRenderer | undefined;
  try {
    page = createPluginsPage({
      peer: {
        listPlugins: async () => management.list(),
        reviewPlugin: (path, digest) => management.review("user", path, digest),
        updatePlugin: (path, digest) => management.review("user", path, digest),
        approvePlugin: (reviewId) => management.approve("user", reviewId, "profile"),
        settlePluginUpdate: (origin, packageId, mode) =>
          management.settleUpdate(origin, packageId, mode, "user", "profile"),
        removePlugin: (origin, packageId, mode, uninstall, purge) =>
          management.remove(origin, packageId, mode, uninstall, purge),
        setPluginEnabled: (origin, packageId, scope, enabled) => {
          if (scope === "profile") throw new Error("This fixture selects project/global scope");
          return management.setEnabled(origin, packageId, scope, enabled);
        },
      },
      connected: () => true,
      onClose() {
        closeCount++;
      },
      invokerId: "90000000",
      ...(provenance
        ? (() => {
            const entry = {
              ...reviewed.identity,
              provenance: provenance === "hosted" ? ("community" as const) : provenance,
              description: "Reviewed fixture package",
              source: "https://example.test/commit/fixture/managed",
              manifestSha256: `sha256:${createHash("sha256").update(JSON.stringify(reviewed)).digest("hex")}`,
              artifactSha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
            };
            if (provenance !== "hosted")
              return { catalog: { schemaVersion: 1 as const, revision: 1, packages: [entry] } };
            const index = {
              schemaVersion: 1 as const,
              revision: 3,
              generatedAt: "2026-01-01T00:00:00Z",
              packages: [
                {
                  ...entry,
                  provenance: "community" as const,
                  tag: "v0.1.0",
                  manifestUrl: entry.source,
                  artifactUrl: "https://forge.example/acme/managed/releases/managed.tgz",
                  evidence: {
                    kind: "origin-hosted" as const,
                    manifestFinalUrl: entry.source,
                    artifactFinalHost: "forge.example",
                  },
                },
              ],
            };
            return {
              hostedIndex: {
                readCache: async () => {
                  hosted.reads++;
                  return undefined;
                },
                refresh: async (signal?: AbortSignal) => {
                  hosted.refreshes++;
                  if (signal) hosted.signal = signal;
                  if (hosted.hang) {
                    // Like the real client, an aborted request settles with an "unavailable" result.
                    await new Promise<void>((release) =>
                      signal?.addEventListener("abort", () => release()),
                    );
                    return { status: "unavailable" as const, reason: "aborted" };
                  }
                  return { status: "fresh" as const, index, fetchedAt: "now", hidden: [] };
                },
              },
            };
          })()
        : {}),
    });
    if (collision) {
      writeFileSync(
        join(source, "plugin-manifest.json"),
        JSON.stringify({ ...reviewed, identity: { ...reviewed.identity, id: "neighbor" } }),
      );
      const neighbor = join(root, "neighbor.tgz");
      c({ cwd: source, gzip: true, sync: true, file: neighbor }, [
        "plugin-manifest.json",
        "peer.mjs",
      ]);
      const review = await management.review(
        "user",
        neighbor,
        `sha256:${createHash("sha256").update(readFileSync(neighbor)).digest("hex")}`,
      );
      await management.approve("user", review.reviewId, "profile");
    }
    const mounted = mountView(page.source, { viewport: { columns: 100, rows: 40 } });
    renderer = mounted.renderer;
    await page.refresh();
    await renderer.user.idle();
    await check({
      page,
      closeCount: () => closeCount,
      renderer,
      registry: mounted.registry,
      management,
      generations: runtime.generations,
      artifactPath,
      hosted,
      state: new PrivateEffectState(join(root, "state"), workspace),
    });
  } finally {
    renderer?.dispose();
    page?.dispose();
    await runtime.close();
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}
async function click(renderer: ComponentTestRenderer, name: string) {
  const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
  assert.ok(receipt.ok, inspect(receipt, { depth: 5 }));
  assert.equal(receipt.value.pointer?.activated, true, renderer.screen.captureText());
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
void test("update progress offers drain by pointer and cancellation by keyboard", async (context) => {
  await fixture(async (input) => {
    await reviewLocal(input);
    const { management, renderer, page } = input;
    await click(renderer, "Approve reviewed installation");
    const installed = management.list();
    const item = installed.packages[0];
    assert.ok(item);
    context.mock.method(management, "list", () => ({
      ...installed,
      packages: [{ ...item, update: { state: "draining", runs: 2, writers: 1 } }],
    }));
    const modes: string[] = [];
    context.mock.method(
      management,
      "settleUpdate",
      (_origin: string, _packageId: string, mode: string) => {
        modes.push(mode);
        return Promise.resolve(management.list());
      },
    );
    await page.refresh();
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Update: draining; retained runs: 2; writers: 1/u);
    await click(renderer, "Drain old work");
    const cancel = renderer.screen.getByRole("button", { name: "Cancel old work" });
    for (let index = 0; index < 40 && renderer.screen.queryFocused() !== cancel.nodeId; index++) {
      assert.ok((await renderer.user.keyboard("Tab")).ok);
      await renderer.user.idle();
    }
    assert.equal(renderer.screen.queryFocused(), cancel.nodeId);
    assert.ok((await renderer.user.keyboard("Enter")).ok);
    await renderer.user.idle();
    assert.deepEqual(modes, ["drain", "cancel"]);
    context.mock.method(management, "list", () => ({
      ...installed,
      packages: [
        { ...item, update: { state: "done", runs: 0, writers: 0, reason: "cleanup failed" } },
      ],
    }));
    await page.refresh();
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Committed cleanup: cleanup failed/u);
    assert.doesNotMatch(renderer.screen.captureText(), /Refused: cleanup failed/u);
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
    // Scroll one row at a time to the measured end so no wrapped paragraph can fall between pages.
    for (let index = 0; index < 200; index++) {
      assert.ok((await renderer.user.keyboard("ArrowDown")).ok);
      // The React view renders the scrolled offset in the frame the keystroke invalidates.
      await renderer.user.idle();
      const next = renderer.screen.captureText();
      if (next === paragraphs.at(-1)) break;
      paragraphs.push(next);
    }
    assert.match(paragraphs.join("\n"), /Context bytes: measured/u);
    assert.match(paragraphs.join("\n").replaceAll(/\s+/gu, " "), /External overhead is unknown/u);
    assert.equal(management.list().packages.length, 0);
    for (const columns of [36, 24]) {
      assert.ok((await renderer.user.resize({ columns, rows: 28 })).ok);
      await renderer.user.idle();
      assert.ok(renderer.screen.getByRole("button", { name: "Approve reviewed installation" }));
      const narrowDetail = renderer.screen.getByRole("region", {
        name: "Plugin details and installation review",
      });
      for (
        let index = 0;
        index < 12 && renderer.screen.queryFocused() !== narrowDetail.nodeId;
        index++
      ) {
        assert.ok((await renderer.user.keyboard("Tab")).ok);
      }
      renderer.screen.assertFocus(narrowDetail.nodeId);
      const pages: string[] = [];
      const moved = await renderer.user.keyboard("Home");
      assert.ok(moved.ok && moved.value.command, inspect(moved, { depth: 5 }));
      assert.match(inspect(moved.value.command), /plugins.scroll.Home/u);
      for (let index = 0; index < 60; index++) {
        pages.push(renderer.screen.captureText());
        assert.ok((await renderer.user.keyboard("PageDown")).ok);
      }
      assert.match(pages.join("\n").replaceAll("\n", ""), /Full user access.*unsigned/u);
      assert.match(pages.join("\n").replaceAll("\n", ""), /Permissions:.*state.read/u);
      // A page boundary can fall inside a wrapped sentence; "overhead is unknown" stays on one row.
      assert.match(pages.join("\n").replaceAll(/\s+/gu, " "), /overhead is unknown/u);
    }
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
    assert.equal(management.list().packages[0]?.enabled, false, renderer.screen.captureText());
    assert.equal(input.closeCount(), 0, "Disable must not hit the dialog Close target");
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
      await click(renderer, "Remove (keep data)");
      assert.equal(management.list().packages.length, 1, "Remove requires confirmation");
      await click(renderer, "Confirm remove (keep data) (drain)");
      assert.equal(management.list().packages[0]?.state, "removal-incomplete");
      assert.ok(management.list().packages[0]?.remaining.length);
      assert.match(renderer.screen.captureText(), /Removal incomplete:.*generation lease/u);
    } finally {
      lease.release();
    }
    await click(renderer, "Removal mode: drain");
    await click(renderer, "Remove (keep data)");
    await click(renderer, "Confirm remove (keep data) (cancel)");
    assert.equal(management.list().packages.length, 0);
    assert.match(renderer.screen.captureText(), /Package removed/u);
    await click(renderer, "Close");
    assert.equal(input.closeCount(), 1, "Close retains its independent pointer target");
  });
});

void test("remove and delete package data discloses profile namespaces and requires explicit confirmation", async () => {
  await fixture(async (input) => {
    const { renderer, management, state, page } = input;
    await reviewLocal(input);
    await click(renderer, "Approve reviewed installation");
    const slot = await state.prepare(
      { kind: "state.compare-exchange", key: "document", expectedRevision: null, value: "saved" },
      {
        occurrence: {
          instance: {
            runtimeId: "runtime",
            instanceId: "instance",
            profileId: "profile",
            configRevision: "config",
            generation: "generation",
            stateNamespace: "notes",
            package: {
              origin: "fixture",
              id: "managed",
              digest: "digest",
              version: { major: 1, minor: 0, patch: 0 },
            },
          },
          operationId: null,
          runId: null,
          permissionMode: "declared",
          requestedCapabilities: ["state.write"],
          permissionCeiling: ["state.write"],
          deadline: 10000,
          purpose: "invocation",
          admittedConfig: {},
          registryLease: "test-lease",
        },
        occurrenceId: "occurrence",
        actionId: "action",
        actionRevision: "revision",
        signal: new AbortController().signal,
        deadline: performance.now() + 1000,
        assertCurrent() {},
      },
    );
    await slot.dispatch();
    slot.release();
    await page.refresh();
    await renderer.user.idle();
    await click(renderer, "Remove and delete package data");
    assert.equal(management.list().packages.length, 1);
    assert.equal(state.packageData("fixture", "managed").files.length, 1);
    assert.match(renderer.screen.captureText(), /Profile profile: namespace notes/u);
    await click(renderer, "Remove (keep data)");
    assert.equal(state.packageData("fixture", "managed").files.length, 1);
    await click(renderer, "Remove and delete package data");
    await click(renderer, "Confirm remove and delete data (drain)");
    assert.equal(management.list().packages.length, 0);
    assert.deepEqual(state.packageData("fixture", "managed").namespaces, []);
    assert.equal(state.packageData("fixture", "managed").files.length, 0);
    assert.match(renderer.screen.captureText(), /Package removed and package data deleted/u);
  });
});

void test("retained approval activation cannot approve a replacement review", async () => {
  await fixture(async (input) => {
    const { renderer, registry, management } = input;
    await reviewLocal(input);
    const retainedId = liveCommandId(registry, "plugins.approve");
    const retained = mountedAction(registry, "plugins.approve");
    await click(renderer, "Discard review");
    assert.equal(
      registry.getHandler(liveCommandId(registry, "plugins.approve")),
      undefined,
      "a discarded review's control no longer owns plugins.approve",
    );
    await click(renderer, "Review local .tgz / update");
    assert.ok(registry.getHandler(liveCommandId(registry, "plugins.approve")));
    await dispatchStale(() =>
      retained({
        commandId: retainedId,
        nodeId: "0",
        actionId: "0",
        inputRoute: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    );
    await renderer.user.idle();
    assert.equal(management.list().packages.length, 0);
    await click(renderer, "Approve reviewed installation");
    assert.equal(management.list().packages[0]?.state, "active");
  });
});

for (const provenance of ["official", "community"] as const) {
  void test(`catalog ${provenance} selection requires review then separate approval`, async () => {
    await fixture(async (input) => {
      const { renderer, management } = input;
      await click(renderer, "Browse");
      const label = `managed@0.1.0 · ${provenance === "official" ? "Official (bundled catalog)" : "Community"} — unsigned`;
      await click(renderer, label);
      assert.match(renderer.screen.captureText(), /Exact source:/u);
      assert.equal(management.list().packages.length, 0);
      await reviewLocal(input);
      assert.equal(
        management.list().packages.length,
        0,
        "Catalog selection and review grant no installation authority",
      );
      assert.match(renderer.screen.captureText(), /Full user access.*unsigned/u);
      await click(renderer, "Approve reviewed installation");
      assert.equal(management.list().packages[0]?.state, "active");
    }, provenance);
  });
}

void test("catalog refuses changed executable archive bytes before exposing approval", async () => {
  await fixture(async (input) => {
    const { renderer, management, artifactPath } = input;
    await click(renderer, "Browse");
    await click(renderer, "managed@0.1.0 · Official (bundled catalog) — unsigned");
    writeFileSync(
      artifactPath,
      Buffer.concat([readFileSync(artifactPath), Buffer.from("changed")]),
    );
    await reviewLocal(input);
    assert.match(renderer.screen.captureText(), /Archive digest does not match the catalog pin/u);
    assert.throws(
      () => renderer.screen.getByRole("button", { name: "Approve reviewed installation" }),
      /no button named/u,
    );
    assert.equal(management.list().packages.length, 0);
  }, "official");
});

void test("live command collision is disclosed before installation approval", async () => {
  await fixture(
    async (input) => {
      const { renderer, management, page } = input;
      await reviewLocal(input);
      await page.source.whenIdle();
      await renderer.user.idle();
      const pages = [renderer.screen.captureText()];
      const detail = renderer.screen.getByRole("region", {
        name: "Plugin details and installation review",
      });
      for (let index = 0; index < 24 && renderer.screen.queryFocused() !== detail.nodeId; index++) {
        assert.ok((await renderer.user.keyboard("Tab")).ok);
        await renderer.user.idle();
      }
      renderer.screen.assertFocus(detail.nodeId);
      const home = await renderer.user.keyboard("Home");
      assert.ok(home.ok && home.value.command, inspect(home, { depth: 4 }));
      assert.match(inspect(home.value.command), /plugins.scroll.Home/u);
      await page.source.whenIdle();
      await renderer.user.idle();
      pages.push(renderer.screen.captureText());
      // Scroll to the measured end: the review is longer when its wrapped rows are taller.
      for (let index = 0; index < 60; index++) {
        assert.ok((await renderer.user.keyboard("PageDown")).ok);
        await page.source.whenIdle();
        await renderer.user.idle();
        const next = renderer.screen.captureText();
        if (next === pages.at(-1)) break;
        pages.push(next);
      }
      // Word wrap drops the space at a row break and long ids wrap mid-token: compare without whitespace.
      const text = pages.join(" ").replaceAll(/\s/gu, "");
      assert.match(text, /Activecommandnamecollision.*profileprofile:\/status/u);
      assert.match(text, /fixture\/managed:status/u);
      assert.match(text, /fixture\/neighbor:status/u);
      assert.deepEqual(
        management.list().packages.map(({ binding }) => binding.manifest.identity.id),
        ["neighbor"],
      );
      await click(renderer, "Approve reviewed installation");
      assert.deepEqual(
        new Set(management.list().packages.map(({ binding }) => binding.manifest.identity.id)),
        new Set(["managed", "neighbor"]),
      );
    },
    undefined,
    true,
  );
});

void test("hosted discovery contacts the index only on Search and feeds the same review-then-approve flow", async () => {
  await fixture(async (input) => {
    const { renderer, management, hosted } = input;
    await click(renderer, "Browse");
    assert.equal(hosted.refreshes, 0, "opening Browse must not touch the network");
    assert.equal(hosted.reads, 1, "Browse reads only the local cache");
    await click(renderer, "Search hosted index");
    assert.equal(hosted.refreshes, 1);
    const label = /^managed@0\.1\.0 · Community \(hosted index\) — unsigned/u;
    await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: label }));
    await renderer.user.idle();
    const screen = renderer.screen.captureText();
    assert.match(screen, /Archive reference \(not fetched by SyPi/u);
    assert.match(screen, /no signature or safety review is implied/u);
    assert.equal(management.list().packages.length, 0, "A list click executes nothing");
    await reviewLocal(input);
    assert.equal(management.list().packages.length, 0, "Review grants no installation authority");
    await click(renderer, "Approve reviewed installation");
    assert.equal(management.list().packages[0]?.state, "active");
  }, "hosted");
});

void test("hosted search can be cancelled and leaves the bundled catalog usable", async () => {
  await fixture(async (input) => {
    const { renderer, hosted } = input;
    hosted.hang = true;
    await click(renderer, "Browse");
    const searching = renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Search hosted index" }),
    );
    await searching;
    await renderer.user.idle();
    assert.equal(hosted.refreshes, 1);
    await click(renderer, "Cancel search");
    assert.equal(hosted.signal?.aborted, true);
    assert.match(renderer.screen.captureText(), /Search cancelled/u);
    assert.ok(renderer.screen.getByRole("button", { name: /^goal@0\.1\.0 · Official/u }));
  }, "hosted");
});
