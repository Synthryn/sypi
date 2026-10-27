import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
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
  { timeout: 15000 },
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
        ...editor.actions,
        "profile.layout.next": () => editor.choosePluginLayout("next"),
        "profile.layout.previous": () => editor.choosePluginLayout("previous"),
        ...Object.fromEntries(
          (["left", "right", "earlier", "later", "remove"] as const).map((operation) => [
            `profile.layout.${operation}`,
            () => editor.changePluginLayout(operation),
          ]),
        ),
      };
      const renderer = testRender(editor.source, {
        viewport: { columns: 160, rows: 100 },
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
      const layout = () => peer.resolveDraft(profileId).sections.appearance.values["hostLayout"];
      try {
        await waitForNativeWorkspace(
          editor,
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
          editor,
          renderer,
          () => Array.isArray(layout()),
          "first layout placement",
        );
        await click("Next registered layout");
        await click("Place layout left");
        await waitForNativeWorkspace(
          editor,
          renderer,
          () => JSON.stringify(layout()).includes("two"),
          "second layout placement",
        );
        await click("Move layout earlier");
        await waitForNativeWorkspace(
          editor,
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
          editor,
          renderer,
          () => JSON.stringify(layout()).includes('"slot":"right"'),
          "keyboard placement",
        );
        await editor.discard();
        assert.equal(
          observer.resolveDraft(profileId).sections.appearance.values["hostLayout"],
          undefined,
        );
      } finally {
        disposeUi();
        disposeUi = undefined;
      }
    } finally {
      try {
        disposeUi?.();
      } finally {
        await service.close();
      }
    }
  },
);
