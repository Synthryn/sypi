import { Text } from "@sytui/react";
import { createElement } from "react";
import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { createLayoutSource } from "../plugins/layout.native-helper.tsx";
import { changeLayoutPreference } from "./plugin-layout-preferences.ts";
import type { PluginSlotSelection } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { ContributionSnapshot } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createProfileEditor } from "./editor.tsx";
import { prepareReactSurfaces } from "./react.native-helper.ts";
await prepareReactSurfaces();

const selector = (id: string) => ({
  origin: "fixture",
  packageId: "panels",
  contributionId: id,
});

void test(
  "registered layout controls preserve profile drafts and reject retired generations",
  { timeout: 100000 },
  async () => {
    const service = await recordedServiceFixture("registered-layout", "client.runtime.open");
    let disposeUi: (() => void) | undefined;
    try {
      const initial = await service.peer.openWorkspace();
      const profileId = initial.runtime.profile.id;
      const observer = createRemoteProfilePeer(await service.connect("user"));
      await observer.openDraft(profileId);
      let snapshot: ContributionSnapshot = {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        cursor: { streamId: "stream", sequence: "1" },
        registryRevision: "1",
        configRevision: "1",
        deliveries: [],
        records: ["one", "two"].map((id) => ({
          key: {
            origin: "fixture",
            packageId: "panels",
            contributionId: id,
            generation: "generation-1",
          },
          package: {
            origin: "fixture",
            id: "panels",
            digest: "digest",
            version: { major: 1, minor: 0, patch: 0 },
          },
          registrationId: id,
          revision: "1",
          state: "eligible",
          descriptor: {
            kind: "layout",
            contributionId: id,
            placement: { slot: "left", position: 0 },
            style: { direction: "column", gap: 0 },
            components: [],
            fallback: { kind: "text", text: "Unavailable" },
          },
        })),
      };
      const peer = {
        ...service.peer,
        getLayoutSnapshot: () => snapshot,
      };
      const editor = createProfileEditor({ id: profileId, label: "Work" }, peer, () => {});
      disposeUi = () => editor.dispose();
      const actions = {
        "profile.layout.next": () => editor.choosePluginLayout("next"),
        "profile.layout.previous": () => editor.choosePluginLayout("previous"),
        ...Object.fromEntries(
          (["left", "right", "earlier", "later", "remove", "expand", "collapse"] as const).map(
            (operation) => [
              `profile.layout.${operation}`,
              () => editor.changePluginLayout(operation),
            ],
          ),
        ),
      };
      const renderer = renderView(editor.source, {
        viewport: { columns: 120, rows: 50 },
        actions,
      });
      disposeUi = () => {
        try {
          assert.ok(renderer.dispose().ok);
        } finally {
          editor.dispose();
        }
      };
      const click = async (name: string) => {
        assert.ok(
          (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
          name,
        );
        await renderer.user.idle();
      };
      /** The Settings shell shows one section at a time; the layout controls live in Layout. */
      const showLayout = async () => {
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => editor.appearancePreview() !== undefined,
          "profile draft loaded",
        );
        editor.showShellSection("layout");
        await editor.source.whenIdle();
        await renderer.user.idle();
      };
      const layout = () => peer.resolveDraft(profileId).sections.appearance.values["hostLayout"];
      try {
        await showLayout();
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => {
            const button = renderer.screen.queryByRole("button", {
              name: "Next registered layout",
            });
            return !!button?.node && !button.node.state.disabled;
          },
          "registered layouts",
        );
        await click("Next registered layout");
        await click("Place layout left");
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => Array.isArray(layout()),
          "first layout placement",
        );
        await click("Next registered layout");
        await click("Place layout left");
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => JSON.stringify(layout()).includes("two"),
          "second layout placement",
        );
        await click("Move layout earlier");
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () =>
            JSON.stringify(layout()) ===
            JSON.stringify([
              { slot: "left", contents: [selector("two"), selector("one")], collapsed: false },
            ]),
          "ordered layouts",
        );
        assert.equal(
          observer.resolveDraft(profileId).sections.appearance.values["hostLayout"],
          undefined,
        );
        const before = JSON.stringify(layout());
        snapshot = {
          ...snapshot,
          records: snapshot.records.filter((record) => record.key.contributionId !== "two"),
        };
        await editor.changePluginLayout("right");
        await renderer.user.idle();
        assert.equal(JSON.stringify(layout()), before);
        assert.match(renderer.screen.captureText(), /retired or changed/u);
        await click("Next registered layout");
        const right = renderer.screen.getByRole("button", { name: "Place layout right" });
        for (let step = 0; step < 40 && renderer.screen.queryFocused() !== right.nodeId; step++)
          assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        assert.equal(renderer.screen.queryFocused(), right.nodeId);
        assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => JSON.stringify(layout()).includes('"slot":"right"'),
          "keyboard placement",
        );
        await editor.discard();
        assert.equal(
          observer.resolveDraft(profileId).sections.appearance.values["hostLayout"],
          undefined,
        );
        editor.updateSelectedProfile({ id: profileId, label: "Work" });
        await showLayout();
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => {
            const button = renderer.screen.queryByRole("button", {
              name: "Next registered layout",
            });
            return !!button?.node && !button.node.state.disabled;
          },
          "reopened layout editor",
        );
        await click("Next registered layout");
        await click("Place layout left");
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => Array.isArray(layout()),
          "restored placement",
        );
        await click("Collapse layout module");
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => JSON.stringify(layout()).includes('"expanded":false'),
          "collapsed module",
        );
        const expand = renderer.screen.getByRole("button", { name: "Expand layout module" });
        for (let step = 0; step < 50 && renderer.screen.queryFocused() !== expand.nodeId; step++)
          assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        assert.equal(renderer.screen.queryFocused(), expand.nodeId);
        assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => JSON.stringify(layout()).includes('"expanded":true'),
          "expanded module",
        );
        await click("Collapse layout module");
        await waitForNativeWorkspace(
          editor.source,
          renderer,
          () => JSON.stringify(layout()).includes('"expanded":false'),
          "saved collapsed module",
        );
        await editor.save();
        await renderer.user.idle();
        await observer.discardDraft(profileId);
        const reopened = await observer.loadDraft(profileId);
        assert.equal(
          JSON.stringify(reopened.sections.appearance.values["hostLayout"]),
          JSON.stringify([
            { slot: "left", contents: [{ ...selector("one"), expanded: false }], collapsed: false },
          ]),
        );
      } finally {
        disposeUi();
        disposeUi = undefined;
      }
      await assertInstalledSidebarComposition();
    } finally {
      try {
        disposeUi?.();
      } finally {
        await service.close();
      }
    }
  },
);

async function assertInstalledSidebarComposition() {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      const profile = profiles[0];
      assert.ok(profile);
      profiles.splice(1);
      profile.packages.push({ origin: "fixture", packageId: "second", enabled: true });
      for (const artifact of [{ artifactPath, sha256 }, replacement("second")]) {
        const review = await management.review("user", artifact.artifactPath, artifact.sha256);
        await management.approve("user", review.reviewId, "profile");
      }
      const first = { origin: "fixture", packageId: "managed", contributionId: "sidebar" };
      const second = { ...first, packageId: "second" };
      let preferences: readonly PluginSlotSelection[] = [
        { slot: "left", contents: [first, second], collapsed: false },
      ];
      const layout = createLayoutSource({
        snapshot: () => ({
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          cursor: { streamId: "stream", sequence: "1" },
          registryRevision: runtime.dispatcher.registry.revision,
          configRevision: "config",
          deliveries: [],
          records: runtime.dispatcher.discover("profile"),
          layout: preferences,
        }),
        host: createElement(Text<{ text: string }>, { text: "Composer and approvals" }),
      });
      const { source } = layout;
      const renderer = testRender(source, { viewport: { columns: 160, rows: 40 } });
      const bodies = () =>
        renderer.screen.captureText().match(/Installed sidebar body/gu)?.length ?? 0;
      try {
        await renderer.user.idle();
        assert.equal(bodies(), 2);
        preferences = changeLayoutPreference(preferences, first, "collapse");
        layout.invalidate();
        await renderer.user.idle();
        assert.equal(bodies(), 1);
        await management.setEnabled("fixture", "managed", "project", false);
        layout.invalidate();
        await renderer.user.idle();
        assert.equal(bodies(), 1);
        assert.doesNotMatch(renderer.screen.captureText(), /fixture\/managed/u);
        assert.match(renderer.screen.captureText(), /fixture\/second/u);
        await management.setEnabled("fixture", "managed", "project", true);
        layout.invalidate();
        await renderer.user.idle();
        assert.equal(bodies(), 1);
        assert.match(renderer.screen.captureText(), /fixture\/managed/u);
        preferences = changeLayoutPreference(preferences, first, "expand");
        layout.invalidate();
        await renderer.user.idle();
        assert.equal(bodies(), 2);
        assert.ok((await renderer.user.resize({ columns: 40, rows: 40 })).ok);
        await renderer.user.idle();
        assert.equal(bodies(), 0);
        assert.match(renderer.screen.captureText(), /Composer and approvals/u);
        assert.ok((await renderer.user.resize({ columns: 160, rows: 40 })).ok);
        await renderer.user.idle();
        assert.equal(bodies(), 2);
      } finally {
        assert.ok(renderer.dispose().ok);
        source.unmount();
      }
    },
    false,
    false,
    false,
    false,
    false,
    false,
    true,
  );
}
