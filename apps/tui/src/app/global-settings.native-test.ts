import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import type { ProfileEditorPeer } from "../profiles/editor.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import { createClientWorkspace } from "./client-app.tsx";

await prepareFullPresentation();
await prepareMinimalPresentation();

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function readEntry<T>(promise: Promise<T>): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("actual field read did not enter within 60000ms")),
          60_000,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function fixture(mode: "full" | "minimal", holdInitialRead = false) {
  const service = await recordedServiceFixture(`global-settings-${mode}`, "client.runtime.open");
  const initial = await service.peer.openWorkspace();
  const profileId = initial.runtime.profile.id;
  await service.peer.setContextSettings(profileId, {
    updates: { warningThreshold: 83 },
  });
  await service.peer.openProfileEditor(profileId);
  const before = JSON.stringify(service.peer.resolveDraft(profileId));
  const savedRevision = service.peer.getProfileEditorState(profileId)?.savedRevision;
  assert.ok(savedRevision);
  const entered = barrier();
  const release = barrier();
  let hold = holdInitialRead;
  const peer: ProfileEditorPeer = {
    ...service.peer,
    async openProfileEditor(owner, guard) {
      const reply = await service.peer.openProfileEditor(owner, guard);
      if (hold) {
        hold = false;
        entered.resolve();
        await release.promise;
      }
      return reply;
    },
  };
  let submissions = 0;
  const workspace = createClientWorkspace({
    presentationMode: mode,
    initialSnapshot: initial.runtime,
    initialSnapshotFrame: initial.snapshotFrame,
    profilePeer: peer,
    ...(initial.activeStop ? { initialStopTarget: initial.activeStop } : {}),
    ...(initial.nextDestination ? { nextDestination: initial.nextDestination } : {}),
    requestResync: (reason) => {
      throw new Error(`Unexpected settings resync: ${reason}`);
    },
    sendFrame: async () => {
      submissions++;
      throw new Error("Settings must not submit a model turn");
    },
  });
  let renderer: ComponentTestRenderer<number>;
  try {
    renderer = renderNode(createElement(workspace.Frame), {
      viewport: { columns: 100, rows: 40 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
  } catch (error) {
    release.resolve();
    workspace.dispose();
    await service.close();
    throw error;
  }
  let closed = false;
  const journey = createNativeJourney(renderer);
  /** Full has a Search button; Minimal opens the same palette through its Ctrl+P binding. */
  async function openPalette() {
    if (renderer.screen.queryByRole("button", { name: "Search" })) {
      await journey.click("button", "Search");
      return;
    }
    assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
    await journey.idle();
  }
  /** Full has Session and Profiles buttons in its top bar; Minimal reaches them through the palette. */
  async function navigate(name: "Session" | "Profiles") {
    // Settings replaces the top bar, so Full also leaves it through the palette.
    if (renderer.screen.queryByRole("button", { name })) {
      await journey.click("button", name);
      return;
    }
    await openPalette();
    await journey.click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill(`@commands ${name}`)).ok);
    await journey.idle();
    await journey.click("listitem", name);
  }
  async function selectField(keyboard = false) {
    await openPalette();
    await journey.click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill("@settings Context warning threshold")).ok);
    await journey.idle();
    const field = renderer.screen.getByRole("listitem", {
      name: "Context warning threshold",
    });
    if (keyboard) {
      assert.ok(field.nodeId);
      for (let step = 0; step < 20 && renderer.screen.queryFocused() !== field.nodeId; step++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await journey.idle();
      }
      renderer.screen.assertFocus(field.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
      await journey.idle();
    } else await journey.click("listitem", "Context warning threshold");
  }
  async function inspection(value: number) {
    await waitForNativeWorkspace(
      workspace,
      renderer,
      () =>
        !!renderer.screen.queryByRole("dialog", {
          name: "Search profile settings",
        }) && renderer.screen.captureText().includes(`Context warning threshold: ${value}`),
      "owned current-profile field inspection",
    );
    assert.match(renderer.screen.captureText(), /Show section scrolls to the field/u);
  }
  return {
    service,
    workspace,
    renderer,
    journey,
    profileId,
    before,
    savedRevision,
    entered: entered.promise,
    release: release.resolve,
    selectField,
    navigate,
    inspection,
    submissions: () => submissions,
    async close() {
      if (closed) return;
      closed = true;
      release.resolve();
      try {
        assert.ok(renderer.dispose().ok);
      } finally {
        workspace.dispose();
        await service.close();
      }
    },
  };
}

for (const mode of ["full", "minimal"] as const) {
  void test(
    `${mode}: global settings opens current profile fields without submitting or saving`,
    { timeout: 100_000 },
    async () => {
      const f = await fixture(mode);
      try {
        await f.journey.click("textbox", "Message input");
        assert.ok((await f.renderer.user.fill(`Retained ${mode} settings draft`)).ok);
        await f.selectField(mode === "minimal");
        await f.inspection(83);
        assert.match(f.renderer.screen.captureText(), /Source: temporary draft/u);
        await f.journey.click("button", "Close search");
        await f.navigate("Session");
        await waitForNativeWorkspace(
          f.workspace,
          f.renderer,
          () =>
            f.renderer.screen.queryByRole("textbox", { name: "Message input" })?.node?.value ===
            `Retained ${mode} settings draft`,
          "retained settings message draft",
        );
        assert.equal(JSON.stringify(f.service.peer.resolveDraft(f.profileId)), f.before);
        assert.equal(
          f.service.peer.getProfileEditorState(f.profileId)?.savedRevision,
          f.savedRevision,
        );
        assert.equal(f.workspace.session.snapshot?.profile.id, f.profileId);
        assert.equal(f.submissions(), 0);
      } finally {
        await f.close();
      }
    },
  );
}

// One replacement per test: each gets its own timeout, and `t.after` closes the service even when
// the body is abandoned at the timeout (a leaked service keeps the whole file alive).
for (const replacement of ["navigation", "profile"] as const) {
  void test(
    `global settings cancels stale field navigation (${replacement} replacement) and accepts a current selection`,
    { timeout: 150_000 },
    async (t) => {
      const f = await fixture("full", true);
      t.after(() => f.close());
      const selection = f.selectField().then(
        () => ({ status: "completed" as const }),
        (reason: unknown) => ({ status: "failed" as const, reason }),
      );
      await readEntry(f.entered);
      assert.match(f.renderer.screen.captureText(), /Opening profile settings/u);
      let currentProfileId = f.profileId;
      let expectedThreshold = 83;
      let navigation: Promise<void> | undefined;
      if (replacement === "navigation") {
        // The Profiles action waits for the held profile read before selecting its section, so its click settles only after release.
        navigation = f.navigate("Profiles");
        await waitForNativeWorkspace(
          f.workspace,
          f.renderer,
          () => f.renderer.screen.captureText().includes("Discarding earlier settings lookup"),
          "explicit profile navigation while lookup waits",
        );
      } else {
        const created = await f.service.peer.createProfile("Other settings owner");
        assert.equal(created.status, "created");
        if (created.status !== "created") throw new Error("new settings owner unavailable");
        currentProfileId = created.profile.id;
        const selected = await f.service.peer.selectProfile(currentProfileId);
        await f.service.peer.setContextSettings(currentProfileId, {
          updates: { warningThreshold: 67 },
        });
        f.workspace.updateSnapshot(
          selected.runtime,
          selected.snapshotFrame,
          selected.pendingApproval,
          selected.activeStop,
          selected.nextDestination,
        );
        expectedThreshold = 67;
      }
      f.release();
      await navigation;
      if (replacement === "navigation")
        await waitForNativeWorkspace(
          f.workspace,
          f.renderer,
          () =>
            f.renderer.screen
              .captureText()
              .includes("Switch, create, copy, export or delete profiles."),
          "profiles section after the held read settles",
        );
      await waitForNativeWorkspace(
        f.workspace,
        f.renderer,
        () =>
          !/Opening profile settings|Discarding earlier settings lookup/u.test(
            f.renderer.screen.captureText(),
          ),
        "owned lookup settlement",
      );
      const activated = await selection;
      if (activated.status === "failed") throw activated.reason;
      await f.journey.idle();
      assert.equal(
        f.renderer.screen.queryByRole("dialog", {
          name: "Search profile settings",
        }),
        null,
      );
      if (replacement === "navigation") await f.navigate("Session");
      await f.selectField();
      await f.inspection(expectedThreshold);
      assert.equal(f.workspace.session.snapshot?.profile.id, currentProfileId);
      assert.equal(f.submissions(), 0);
      await f.journey.click("button", "Close search");
    },
  );
}
