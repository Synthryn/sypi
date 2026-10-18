import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import { Stack, Text } from "sytui/ui";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { WorkspacePresentation, WorkspacePresentationFrame } from "../presentation/select.ts";
import { createClientWorkspace } from "./client-app.tsx";

function fixture(t: TestContext, presentation: WorkspacePresentation) {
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
          { submissionId: target.submissionId, disposition: "started", execution, terminal: null },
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
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "work",
        {
          status: "available",
          definition: { id: "work", displayName: "Work", revision: "1", sections: {} },
        },
      ],
    ]),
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
  const saves: string[] = [];
  const stops: unknown[][] = [];
  const workspace = createClientWorkspace({
    presentation,
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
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
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async () => {
        throw new Error("Unexpected approval");
      },
    },
    sendFrame: async () => {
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
  async function click(name: string, role: "button" | "switch" = "button") {
    assert.ok((await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok);
    await pending;
    await renderer.user.idle();
  }
  async function resize(columns: number) {
    assert.ok((await renderer.user.resize({ columns, rows: 60 })).ok);
    await renderer.user.idle();
    assert.equal(renderer.native.acknowledgement.accepted, true);
  }
  return { workspace, renderer, catalog, saves, stops, target, captured, held, click, resize };
}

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
    await f.click("Save");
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
    assert.equal(f.renderer.screen.queryByRole("button", { name: "Save" }), null);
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
    await f.click("Save");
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
