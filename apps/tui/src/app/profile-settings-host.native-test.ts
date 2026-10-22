import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import { Stack, Text } from "sytui/ui";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { WorkspacePresentation, WorkspacePresentationFrame } from "../presentation/select.ts";
import { createClientWorkspace, type ClientWorkspaceOptions } from "./client-app.tsx";

function fixture(t: TestContext, presentation?: WorkspacePresentation, profileNavigation = false) {
  const identity = {
    runtimeId: "settings-runtime",
    historyId: "settings-history",
    sessionId: "settings-session",
  };
  const execution = {
    profileId: "work",
    runId: "settings-run",
    generation: "1",
    configRevision: "1",
  };
  const target = {
    identity,
    execution,
    submissionId: "settings-submission",
    status: "active" as const,
  };
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: target.submissionId,
            disposition: "started",
            execution,
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  if (replay.status !== "applied") throw new Error("Invalid settings host fixture");
  const profiles = [
    { id: "work", label: "Work", revision: "1" },
    ...(profileNavigation ? [{ id: "other", label: "Other", revision: "1" }] : []),
  ];
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      profiles.map((profile) => [
        profile.id,
        {
          status: "available" as const,
          definition: {
            id: profile.id,
            displayName: profile.label,
            revision: profile.revision,
            sections: {},
          },
        },
      ]),
    ),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set<string>(), model: new Set<string>() },
  });
  const peer = createProfileEditorPeer(catalog, "settings-host");
  const deleteProfile = peer.deleteProfile?.bind(peer);
  const saves: string[] = [];
  const deletes: string[] = [];
  const stops: unknown[][] = [];
  const sent: Uint8Array[] = [];
  const initialSnapshot: ClientWorkspaceOptions["initialSnapshot"] = {
    connection: "connected",
    profile: { id: "work", label: "Work" },
    projection: replay.projection,
    transcript: [],
  };
  const workspace = createClientWorkspace({
    ...(presentation === undefined ? {} : { presentation }),
    initialSnapshotFrame: frame,
    initialSnapshot,
    initialStopTarget: target,
    profilePeer: {
      ...peer,
      async listReportedModels() {
        throw new Error("Unexpected model catalogue request");
      },
      saveDraft(id) {
        saves.push(id);
        return peer.saveDraft(id);
      },
      saveProfileEditor(id, guard) {
        saves.push(id);
        if (!peer.saveProfileEditor) throw new Error("guarded save unavailable");
        return peer.saveProfileEditor(id, guard);
      },
      ...(profileNavigation
        ? {
            listProfiles: () => profiles.filter((profile) => !deletes.includes(profile.id)),
            profileCommandId: (id: string) => `profile.pick.${id}`,
            async selectProfile(id: string) {
              const profile = profiles.find((candidate) => candidate.id === id);
              assert.ok(profile);
              return {
                snapshotFrame: frame,
                savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
                runtime: { ...initialSnapshot, profile },
                profiles: profiles.filter((candidate) => !deletes.includes(candidate.id)),
                providerLabel: "Synthetic",
                activeStop: target,
              };
            },
            deleteProfile(id: string) {
              assert.ok(deleteProfile);
              const result = deleteProfile(id);
              deletes.push(id);
              return result;
            },
          }
        : {}),
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async () => {
        throw new Error("Unexpected approval");
      },
    },
    sendFrame: async (submittedFrame) => {
      sent.push(submittedFrame);
      throw new Error("Unexpected message submission");
    },
    requestResync: (reason) => {
      throw new Error(reason);
    },
  });
  const captured = new Map<string, UIActionContext>();
  const held = new Set<string>();
  let pending = Promise.resolve();
  const actions = new Proxy(workspace.actions, {
    get(actionTable, key) {
      const action = Reflect.get(actionTable, key);
      if (typeof key !== "string" || typeof action !== "function") return action;
      return (input?: UIActionContext) => {
        if (input) captured.set(key, input);
        if (held.delete(key)) return;
        pending = Promise.resolve(action(input));
        return pending;
      };
    },
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, { viewport: { columns: 120, rows: 60 }, actions });
  } catch (error) {
    workspace.source.dispose();
    throw error;
  }
  t.after(() => {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      workspace.source.dispose();
    }
  });
  async function click(name: string, role: "button" | "switch" | "option" = "button") {
    assert.ok((await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok);
    await pending;
    await renderer.user.idle();
  }
  async function resize(columns: number) {
    assert.ok((await renderer.user.resize({ columns, rows: 60 })).ok);
    await renderer.user.idle();
    assert.equal(renderer.native.acknowledgement.accepted, true);
  }
  return {
    workspace,
    renderer,
    catalog,
    saves,
    deletes,
    stops,
    sent,
    target,
    captured,
    held,
    click,
    resize,
  };
}

void test(
  "Full profile inputs cannot publish or delete a replaced owner or reopened prompt",
  { timeout: 20_000 },
  async (t) => {
    const f = fixture(t, undefined, true);
    await f.renderer.user.idle();
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    await f.click("Profiles");
    await f.click("Dark appearance", "switch");
    const draftA = structuredClone(f.catalog.getDraft("settings-host", "work"));
    f.held.add("profile.save");
    await f.click("Save ALL profile changes");
    const saveA = f.captured.get("profile.save");
    assert.ok(saveA);
    await f.click("Delete profile");
    const deleteA = f.captured.get("profile.delete.request");
    assert.ok(deleteA);
    f.held.add("profile.delete.confirm");
    await f.click("Confirm delete");
    const confirmA = f.captured.get("profile.delete.confirm");
    assert.ok(confirmA);
    await f.click("Keep profile");
    await f.click("Delete profile");
    const reopenedConfirm = f.workspace.actions["profile.delete.confirm"];
    assert.ok(reopenedConfirm);
    await reopenedConfirm(confirmA);
    await f.renderer.user.idle();
    assert.deepEqual(f.deletes, []);
    assert.ok(f.renderer.screen.getByRole("dialog", { name: "Delete profile" }));
    await f.click("Keep profile");
    await f.click("Saved profiles");
    await f.click("Other", "option");
    assert.match(f.renderer.screen.captureText(), /Profile: Other/u);
    const saveB = f.workspace.actions["profile.save"];
    const deleteB = f.workspace.actions["profile.delete.request"];
    assert.ok(saveB);
    assert.ok(deleteB);
    await saveB(saveA);
    await deleteB(deleteA);
    await f.renderer.user.idle();
    assert.deepEqual(f.saves, []);
    assert.deepEqual(f.deletes, []);
    assert.equal(f.renderer.screen.queryByRole("dialog", { name: "Delete profile" }), null);
    await f.click("Dark appearance", "switch");
    await f.click("Save ALL profile changes");
    assert.deepEqual(f.saves, ["other"]);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "other"), false);
    assert.equal(
      f.catalog.resolve("settings-host", "other").sections.appearance.values["theme"],
      "dark",
    );
    // Saving completes the draft; reopen the editor before deleting.
    await f.click("Open profile editor");
    await f.click("Delete profile");
    const confirmB = f.workspace.actions["profile.delete.confirm"];
    assert.ok(confirmB);
    await confirmB(confirmA);
    await f.renderer.user.idle();
    assert.deepEqual(f.deletes, []);
    assert.ok(f.renderer.screen.getByRole("dialog", { name: "Delete profile" }));
    await f.click("Confirm delete");
    assert.deepEqual(f.deletes, ["other"]);
    assert.throws(
      () => f.catalog.openDraft("deleted-profile-check", "other"),
      /profile other is deleted/u,
    );
    assert.deepEqual(structuredClone(f.catalog.getDraft("settings-host", "work")), draftA);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
    assert.equal(
      f.catalog.resolve("settings-host", "work").sections.appearance.values["theme"],
      "dark",
    );
    await f.click("Stop");
    assert.deepEqual(f.stops, [[f.target.identity, f.target.submissionId, f.target.execution]]);
    assert.deepEqual(f.sent, []);
  },
);

void test(
  "supplied profile presentation rejects hidden origins and restores fresh controls",
  { timeout: 20_000 },
  async (t) => {
    const savedFrames: { compact?: WorkspacePresentationFrame } = {};
    const f = fixture(t, (frame) => {
      if (frame.viewport.columns < 100) savedFrames.compact = frame;
      const content = frame.renderContent(frame.viewport);
      return Stack({
        direction: "column",
        children: [
          frame.renderToolbar("full"),
          frame.viewport.columns >= 100 ? content : Text({ text: "Content hidden" }),
        ],
      });
    });
    await f.renderer.user.idle();
    await f.click("Profiles");
    await f.click("Dark appearance", "switch");
    const draft = structuredClone(f.catalog.getDraft("settings-host", "work"));
    f.held.add("profile.save");
    await f.click("Save ALL profile changes");
    const savedInput = f.captured.get("profile.save");
    assert.ok(savedInput);
    assert.equal(savedInput.inputRoute, "pointer");
    f.held.add("profile.save");
    assert.ok((await f.renderer.user.keyboard({ key: "Enter" })).ok);
    await f.renderer.user.idle();
    const keyboardInput = f.captured.get("profile.save");
    assert.ok(keyboardInput);
    assert.equal(keyboardInput.inputRoute, "keyboard");
    await f.resize(70);
    assert.equal(
      f.renderer.screen.queryByRole("button", { name: "Save ALL profile changes" }),
      null,
    );
    const hiddenSave = f.workspace.actions["profile.save"];
    assert.ok(hiddenSave);
    await hiddenSave(savedInput);
    await hiddenSave(keyboardInput);
    assert.deepEqual(f.saves, []);
    await f.resize(120);
    const restoredSave = f.workspace.actions["profile.save"];
    assert.ok(restoredSave);
    await restoredSave(savedInput);
    await restoredSave(keyboardInput);
    assert.deepEqual(f.saves, []);
    assert.deepEqual(structuredClone(f.catalog.getDraft("settings-host", "work")), draft);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
    f.held.add("profile.save");
    await f.click("Save ALL profile changes");
    const freshInput = f.captured.get("profile.save");
    assert.ok(freshInput);
    assert.equal(freshInput.inputRoute, "pointer");
    assert.notEqual(freshInput.nodeId, savedInput.nodeId);
    const currentSave = f.workspace.actions["profile.save"];
    assert.ok(currentSave);
    const compactFrame = savedFrames.compact;
    assert.ok(compactFrame);
    compactFrame.renderContent({ columns: 30, rows: 12 });
    compactFrame.renderToolbar("full", "priority");
    await currentSave(freshInput);
    await f.renderer.user.idle();
    assert.deepEqual(f.saves, ["work"]);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), false);
  },
);

void test(
  "supplied split toolbar preserves unique native Stop controls",
  { timeout: 20_000 },
  async (t) => {
    const f = fixture(t, (frame) => {
      const priority = frame.renderToolbar("full", "priority");
      return Stack({
        direction: "column",
        children: [
          frame.renderToolbar("full", "navigation"),
          frame.viewport.columns >= 100 ? priority : Text({ text: "Priority hidden" }),
          frame.renderContent(frame.viewport),
        ],
      });
    });
    await f.renderer.user.idle();
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    f.held.add("workspace.stop");
    await f.click("Stop");
    const pointer = f.captured.get("workspace.stop");
    assert.ok(pointer);
    assert.equal(pointer.inputRoute, "pointer");
    assert.deepEqual(f.stops, []);
    await f.resize(70);
    assert.equal(f.renderer.screen.queryByRole("button", { name: "Stop" }), null);
    await f.workspace.actions["workspace.stop"]?.(pointer);
    assert.deepEqual(f.stops, []);
    await f.resize(120);
    const stop = f.renderer.screen.getByRole("button", { name: "Stop" });
    assert.ok(stop.nodeId);
    assert.equal(stop.node?.state.disabled, false);
    for (let tabs = 0; tabs < 16 && f.renderer.screen.queryFocused() !== stop.nodeId; tabs++) {
      assert.ok((await f.renderer.user.keyboard({ key: "Tab" })).ok);
      await f.renderer.user.idle();
    }
    assert.equal(f.renderer.screen.queryFocused(), stop.nodeId);
    assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
    await f.renderer.user.idle();
    assert.deepEqual(f.stops, [[f.target.identity, f.target.submissionId, f.target.execution]]);
    assert.equal(f.captured.get("workspace.stop")?.inputRoute, "keyboard");
    f.workspace.disconnect();
    await f.renderer.user.idle();
    await f.workspace.actions["workspace.stop"]?.(pointer);
    assert.equal(f.stops.length, 1);
  },
);
