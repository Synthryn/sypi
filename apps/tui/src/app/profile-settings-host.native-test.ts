import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { testRender } from "@sytui/testing";
import type { UIActionContext, UIActionHandler } from "sytui";
import { Stack, Text } from "@sytui/react";
import { createElement } from "react";
import {
  baseCommandId,
  dispatchRefused,
  mountedAction,
  mountNode,
  keyboardContext,
  liveCommandIds,
  type MountedNode,
} from "../../../../tests/helpers/action-spy.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import {
  prepareFullPresentation,
  prepareMinimalPresentation,
  type WorkspacePresentation,
} from "../presentation/select.ts";
import { createClientWorkspace, type ClientWorkspaceOptions } from "./client-app.tsx";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type {
  ApprovalOffers,
  StarterOffer,
} from "../../../../packages/runtime/src/service/grants.ts";
import {
  parseMcpApprovalPending,
  type DisplayedGrantChoice,
  type McpApproval,
  type ProfileGrants,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
await prepareFullPresentation();
await prepareMinimalPresentation();

/** The control `commandId` names, without the `:g<n>` or `:<generation>:` a view bound it to. */
function controlOf(commandId: string): string {
  return (baseCommandId(commandId) ?? commandId)
    .replace(/^(consent\.activate):\d+:/u, "$1:")
    .replace(/^(profile\.grants\.activate:[^:]*):\d+:/u, "$1:");
}

/** The command a per-button id belongs to. */
function commandFamily(commandId: string): string {
  return controlOf(commandId).replace(
    /^(consent\.(?:file|mcp|command|plugin)|profile\.grants\.activate):.*/u,
    "$1",
  );
}

function fixture(
  t: TestContext,
  presentation?: WorkspacePresentation,
  profileNavigation = false,
  overrides: Omit<Partial<ClientWorkspaceOptions>, "profilePeer"> & {
    profilePeer?: Partial<ClientWorkspaceOptions["profilePeer"]>;
  } = {},
) {
  const { profilePeer: overriddenPeer, ...workspaceOverrides } = overrides;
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
      // The catalogue peer stores only the theme; a preset card sets the theme and its palette write is a no-op here.
      async setAppearanceSettings(id) {
        return peer.resolveDraft(id);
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
      ...overriddenPeer,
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
    ...workspaceOverrides,
  });
  const captured = new Map<string, UIActionContext>();
  const held = new Set<string>();
  const takenBy = new Map<string, UIActionHandler>();
  let pending = Promise.resolve();
  // Set while a stale or late input is replayed, so the replay is neither recorded nor held.
  let replaying = false;
  let renderer: ReturnType<typeof testRender>;
  let registry: MountedNode["registry"];
  try {
    ({ renderer, registry } = mountNode(
      createElement(workspace.Frame),
      {
        viewport: { columns: 120, rows: 60 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      },
      (boundId, handler) => (input) => {
        if (replaying) return handler(input);
        const commandId = commandFamily(boundId);
        if (input) {
          captured.set(commandId, input);
          takenBy.set(commandId, handler);
        }
        if (held.delete(commandId)) return;
        pending = Promise.resolve(handler(input));
        return pending;
      },
    ));
  } catch (error) {
    workspace.dispose();
    throw error;
  }
  t.after(() => {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      workspace.dispose();
    }
  });
  async function redeliver(
    handler: (context?: UIActionContext) => void | Promise<void>,
    input?: UIActionContext,
  ): Promise<void> {
    replaying = true;
    try {
      await dispatchRefused(
        () => handler(input),
        () => [saves.length, deletes.length, stops.length, sent.length],
      );
    } finally {
      replaying = false;
    }
  }
  /** The handler of the control mounted now for `commandId` (and `input`'s control), if any. */
  function liveHandler(commandId: string, input?: UIActionContext) {
    const live = liveCommandIds(registry).filter((id) => commandFamily(id) === commandId);
    const id = input
      ? live.findLast((candidate) => controlOf(candidate) === controlOf(input.commandId))
      : live.at(-1);
    const handler = id === undefined ? undefined : registry.getHandler(id);
    return id === undefined || !handler
      ? undefined
      : (context: UIActionContext = keyboardContext(id)) => handler(context);
  }
  /** Dispatches to the control mounted now for `commandId` (and `input`'s control); refused when none is. */
  async function current(commandId: string, input?: UIActionContext): Promise<void> {
    const handler = liveHandler(commandId, input);
    if (handler) await redeliver(handler, input);
  }
  /** Delivers `input` to the control mounted now, which must act on it (no refusal is asserted). */
  async function activate(commandId: string, input?: UIActionContext): Promise<void> {
    const handler = liveHandler(commandId, input);
    assert.ok(handler, `no control is mounted for ${commandId}`);
    replaying = true;
    try {
      await handler(input);
    } finally {
      replaying = false;
    }
  }
  /** A replayer that delivers an old input to the control that took it and to the one mounted at this call. */
  function staleOf(commandId: string) {
    const old = takenBy.get(commandId);
    assert.ok(old, `no control took ${commandId}`);
    return async (input: UIActionContext): Promise<void> => {
      await redeliver(() => old(input), input);
      await current(commandId, input);
    };
  }
  async function click(name: string, role: "button" | "option" | "radio" = "button") {
    assert.ok((await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok);
    await pending;
    await renderer.user.idle();
  }
  /** Opens a settings nav section; by command id because the topbar also has a "Profiles" button. */
  async function section(id: string) {
    await activate(`profile.shell.nav.${id}`);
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
    frame,
    initialSnapshot,
    captured,
    held,
    grab: (commandId: string) => mountedAction(registry, commandId),
    redeliver,
    current,
    activate,
    staleOf,
    click,
    section,
    resize,
  };
}

void test(
  "Full profile inputs cannot publish or delete a replaced owner or reopened prompt",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, undefined, true);
    await f.renderer.user.idle();
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    await f.click("Profiles");
    await f.section("appearance");
    await f.click("Synthryn Dark", "radio");
    await f.section("profiles");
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
    await f.current("profile.delete.confirm", confirmA);
    await f.renderer.user.idle();
    assert.deepEqual(f.deletes, []);
    assert.ok(f.renderer.screen.getByRole("dialog", { name: "Delete profile" }));
    await f.click("Keep profile");
    await f.click("Saved profiles");
    await f.click("Other", "option");
    assert.match(f.renderer.screen.captureText(), /Profile: Other/u);
    await f.current("profile.save", saveA);
    await f.current("profile.delete.request", deleteA);
    await f.renderer.user.idle();
    assert.deepEqual(f.saves, []);
    assert.deepEqual(f.deletes, []);
    assert.equal(f.renderer.screen.queryByRole("dialog", { name: "Delete profile" }), null);
    await f.section("appearance");
    await f.click("Synthryn Dark", "radio");
    await f.click("Save ALL profile changes");
    assert.deepEqual(f.saves, ["other"]);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "other"), false);
    assert.equal(
      f.catalog.resolve("settings-host", "other").sections.appearance.values["theme"],
      "dark",
    );
    // Saving completes the draft; reopen the editor before deleting.
    await f.click("Open profile editor");
    await f.section("profiles");
    await f.click("Delete profile");
    await f.current("profile.delete.confirm", confirmA);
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
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, (frame) => {
      return createElement(
        Stack<{ direction: "column" }>,
        { direction: "column" },
        frame.renderToolbar("full"),
        frame.viewport.columns >= 100
          ? frame.renderContent({
              ...frame.viewport,
              rows: frame.viewport.rows - (frame.toolbarRows ?? 0),
            })
          : createElement(Text<{ text: string }>, { text: "Content hidden" }),
      );
    });
    await f.renderer.user.idle();
    await f.click("Profiles");
    await f.section("appearance");
    await f.click("Synthryn Dark", "radio");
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
    const hiddenSave = f.grab("profile.save");
    await f.resize(70);
    assert.equal(
      f.renderer.screen.queryByRole("button", { name: "Save ALL profile changes" }),
      null,
    );
    await f.redeliver(hiddenSave, savedInput);
    await f.redeliver(hiddenSave, keyboardInput);
    assert.deepEqual(f.saves, []);
    await f.resize(120);
    await f.current("profile.save", savedInput);
    await f.current("profile.save", keyboardInput);
    assert.deepEqual(f.saves, []);
    assert.deepEqual(structuredClone(f.catalog.getDraft("settings-host", "work")), draft);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
    f.held.add("profile.save");
    await f.click("Save ALL profile changes");
    const freshInput = f.captured.get("profile.save");
    assert.ok(freshInput);
    assert.equal(freshInput.inputRoute, "pointer");
    assert.notEqual(freshInput.nodeId, savedInput.nodeId);
    await f.activate("profile.save", freshInput);
    await f.renderer.user.idle();
    assert.deepEqual(f.saves, ["work"]);
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), false);
  },
);

void test("Settings save-then-close returns to the workspace", { timeout: 80_000 }, async (t) => {
  const f = fixture(t, (frame) =>
    createElement(
      Stack<{ direction: "column" }>,
      { direction: "column" },
      frame.renderToolbar("full"),
      frame.renderContent({
        ...frame.viewport,
        rows: frame.viewport.rows - (frame.toolbarRows ?? 0),
      }),
    ),
  );
  await f.renderer.user.idle();
  await f.click("Profiles");
  await f.section("appearance");
  await f.click("Synthryn Dark", "radio");
  assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);

  await f.click("Close editor");
  assert.ok(f.renderer.screen.getByRole("dialog", { name: "Unsaved profile changes" }));
  await f.click("Save ALL profile changes and close");
  await f.renderer.user.idle();
  assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), false);
  assert.equal(f.renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }), null);
  assert.equal(f.renderer.screen.queryByRole("button", { name: "Close editor" }), null);
});

void test(
  "Ctrl+S saves the Settings draft while a control holds focus",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, (frame) =>
      createElement(
        Stack<{ direction: "column" }>,
        { direction: "column" },
        frame.renderToolbar("full"),
        frame.renderContent({
          ...frame.viewport,
          rows: frame.viewport.rows - (frame.toolbarRows ?? 0),
        }),
      ),
    );
    await f.renderer.user.idle();
    await f.click("Profiles");
    await f.section("appearance");
    await f.click("Synthryn Dark", "radio");
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);

    // Focus sits on a theme radio, not on the shell container, so only a workspace shortcut can match.
    assert.ok((await f.renderer.user.keyboard({ key: "s", modifiers: ["ctrl"] })).ok);
    await f.renderer.user.idle();
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), false);
  },
);

const settingsOnly: WorkspacePresentation = (frame) => {
  return createElement(
    Stack<{ direction: "column" }>,
    { direction: "column" },
    frame.renderToolbar("full"),
    frame.renderContent({
      ...frame.viewport,
      rows: frame.viewport.rows - (frame.toolbarRows ?? 0),
    }),
  );
};

void test(
  "Ctrl+S does not save while a draft mutation is pending",
  { timeout: 80_000 },
  async (t) => {
    let base: ReturnType<typeof createProfileEditorPeer> | undefined;
    let during: { dirty: boolean; saves: number } | undefined;
    const f = fixture(t, settingsOnly, false, {
      profilePeer: {
        async setAppearanceTheme(id: string, theme: "light" | "dark") {
          assert.ok(base);
          await base.setAppearanceTheme(id, theme);
          // The draft is changed and its mutation has not settled: Save is disabled.
          // Dispatched to the action directly: the renderer is busy delivering this mutation.
          await f.workspace.actions["workspace.profile-save-key"]?.(
            keyboardContext("workspace.profile-save-key"),
          );
          during = {
            dirty: f.catalog.hasUnsavedChanges("settings-host", "work"),
            saves: f.saves.length,
          };
        },
      },
    });
    base = createProfileEditorPeer(f.catalog, "settings-host");
    await f.renderer.user.idle();
    await f.click("Profiles");
    await f.section("appearance");
    await f.click("Synthryn Dark", "radio");
    assert.deepEqual(during, { dirty: true, saves: 0 });

    // Once the mutation settles, the same shortcut saves.
    assert.ok((await f.renderer.user.keyboard({ key: "s", modifiers: ["ctrl"] })).ok);
    await f.renderer.user.idle();
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), false);
  },
);

void test("Ctrl+S does not save behind the open global Search", { timeout: 80_000 }, async (t) => {
  const f = fixture(t, settingsOnly);
  await f.renderer.user.idle();
  await f.click("Profiles");
  await f.section("appearance");
  await f.click("Synthryn Dark", "radio");
  assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);

  assert.ok((await f.renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
  await f.renderer.user.idle();
  assert.ok(f.renderer.screen.getByRole("textbox", { name: "Scoped search" }));
  // Dispatched directly: a real key may be swallowed by the focused textbox before the keymap.
  await f.workspace.actions["workspace.profile-save-key"]?.(
    keyboardContext("workspace.profile-save-key"),
  );
  await f.renderer.user.idle();
  assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
  assert.deepEqual(f.saves, []);
});

const SAVE_KEY = "workspace.profile-save-key";

/** A Settings host with one unsaved theme change, and a Ctrl+S dispatcher that must save or be refused. */
async function dirtySettings(f: ReturnType<typeof fixture>) {
  await f.renderer.user.idle();
  await f.click("Profiles");
  await f.section("appearance");
  await f.click("Synthryn Dark", "radio");
  assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
  const save = f.workspace.actions[SAVE_KEY];
  assert.ok(save);
  return {
    save,
    refused: (input: UIActionContext) => f.redeliver(save, input),
    saved: async (input: UIActionContext = keyboardContext(SAVE_KEY)) => {
      await save(input);
      await f.renderer.user.idle();
      assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), false);
    },
  };
}

void test(
  "Ctrl+S is refused for an aborted, pointer or foreign command and then saves a fresh keyboard one",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, settingsOnly);
    const key = await dirtySettings(f);
    await key.refused({ ...keyboardContext(SAVE_KEY), signal: AbortSignal.abort() });
    await key.refused({ ...keyboardContext(SAVE_KEY), inputRoute: "pointer" });
    await key.refused(keyboardContext("workspace.global-search-key"));
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
    assert.deepEqual(f.saves, []);
    await key.saved();
    assert.equal(f.saves.length, 1);
  },
);

void test(
  "Ctrl+S is refused outside the Settings view and saves once Settings is back",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, settingsOnly);
    const key = await dirtySettings(f);
    await f.workspace.actions["workspace.session"]?.();
    await f.renderer.user.idle();
    assert.ok(f.renderer.screen.getByRole("textbox", { name: "Message input" }));
    await key.refused(keyboardContext(SAVE_KEY));
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
    assert.deepEqual(f.saves, []);
    await f.click("Profiles");
    await key.saved();
  },
);

void test(
  "Ctrl+S is refused behind the editor's own close prompt and saves once it is dismissed",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, settingsOnly);
    const key = await dirtySettings(f);
    await f.click("Close editor");
    assert.ok(f.renderer.screen.getByRole("dialog", { name: "Unsaved profile changes" }));
    await key.refused(keyboardContext(SAVE_KEY));
    assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
    assert.deepEqual(f.saves, []);
    await f.activate("profile.close.cancel");
    await f.renderer.user.idle();
    assert.equal(
      f.renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }),
      null,
    );
    await key.saved();
  },
);

void test("Ctrl+S is refused by a disconnected editor", { timeout: 80_000 }, async (t) => {
  const f = fixture(t, settingsOnly);
  const key = await dirtySettings(f);
  // Control: the same dirty draft and input save while connected (the aborted/pointer/foreign test above).
  const savesBefore = f.saves.length;
  f.workspace.disconnect();
  await f.renderer.user.idle();
  await key.refused(keyboardContext(SAVE_KEY));
  assert.equal(f.catalog.hasUnsavedChanges("settings-host", "work"), true);
  assert.equal(f.saves.length, savesBefore);
});

void test(
  "supplied split toolbar preserves unique native Stop controls",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(t, (frame) => {
      return createElement(
        Stack<{ direction: "column" }>,
        { direction: "column" },
        frame.renderToolbar("full", "navigation"),
        frame.viewport.columns >= 100
          ? frame.renderToolbar("full", "priority")
          : createElement(Text<{ text: string }>, { text: "Priority hidden" }),
        frame.renderContent(frame.viewport),
      );
    });
    await f.renderer.user.idle();
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    f.held.add("workspace.stop");
    await f.click("Stop");
    const pointer = f.captured.get("workspace.stop");
    assert.ok(pointer);
    assert.equal(pointer.inputRoute, "pointer");
    const stopHandler = f.grab("workspace.stop");
    assert.deepEqual(f.stops, []);
    await f.resize(70);
    assert.equal(f.renderer.screen.queryByRole("button", { name: "Stop" }), null);
    await f.redeliver(stopHandler, pointer);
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
    await f.redeliver(stopHandler, pointer);
    assert.equal(f.stops.length, 1);
  },
);

const consentExecution = {
  profileId: "work",
  runId: "settings-run",
  generation: "1",
  configRevision: "1",
};
function fileConsent(id = "file-consent"): PrivateRuntimeApproval {
  return {
    approvalId: id,
    approvalBinding: `binding-${id}`,
    operation: "read",
    grantId: "read",
    execution: consentExecution,
    path: "src/note",
    resourcePath: "/workspace/src/note",
    expectedRevision: "r",
    replacementDigest: "",
    replacement: "",
  };
}
function consentOffers(approvalId: string, command = false): ApprovalOffers {
  const selector = command
    ? {
        family: "command" as const,
        mode: "exact" as const,
        executable: "/usr/bin/env",
        argv: ["src/a"],
        cwd: { kind: "exact" as const, path: "." },
        environmentDigest: "env",
      }
    : {
        family: "file" as const,
        operations: ["read" as const],
        resource: { kind: "exact" as const, path: "src/note" },
      };
  return {
    approvalId,
    profileId: "work",
    workspaceId: "workspace",
    incarnation: "inc",
    epoch: 0,
    revision: "r",
    defaultOfferId: "exact",
    persistentUnavailableReason: null,
    offers: [
      {
        id: "exact",
        selector,
        scope: { kind: "workspace", workspaceId: "workspace" },
        highRisk: false,
        risk: "Exact operation",
      },
      ...(command
        ? ["src/*", "src/**"].map((pattern, index) => ({
            id: `position-${index}`,
            selector: {
              family: "command" as const,
              mode: "positions" as const,
              executable: "/usr/bin/env",
              argv: [
                {
                  kind: "workspace-path" as const,
                  pattern: { kind: "glob" as const, path: pattern },
                },
              ],
              cwd: { kind: "exact" as const, path: "." },
              environmentDigest: "env",
            },
            scope: { kind: "workspace" as const, workspaceId: "workspace" },
            highRisk: true,
            risk: `Future path ${pattern}`,
          }))
        : []),
      {
        id: "all",
        selector,
        scope: { kind: "all-workspaces" },
        highRisk: true,
        risk: "Across projects",
      },
    ],
  };
}

void test("workspace consent routes current controls and fences replaced file controls", async (t) => {
  const decisions: unknown[][] = [];
  const f = fixture(t, undefined, false, {
    initialApproval: fileConsent(),
    approvalPeer: {
      stopSession: async () => undefined,
      getApprovalOffers: async (approval) => consentOffers(approval.approvalId),
      decideApproval: async (...args) => {
        decisions.push(args);
      },
    },
  });
  await f.renderer.user.idle();
  f.held.add("consent.file");
  await f.click("Allow Once — this operation only");
  const stale = f.captured.get("consent.file");
  assert.ok(stale);
  const staleConsent = f.staleOf("consent.file");
  f.workspace.updateSnapshot(
    f.initialSnapshot,
    f.frame,
    { ...fileConsent(), expectedRevision: "replacement" },
    f.target,
  );
  await f.renderer.user.idle();
  await staleConsent(stale);
  assert.equal(decisions.length, 0);
  await f.click("Allow Once — this operation only");
  assert.equal(decisions.length, 1);
  const submitted = decisions[0]?.[0];
  assert.ok(submitted);
  assert.equal((submitted as PrivateRuntimeApproval).expectedRevision, "replacement");
  assert.equal(decisions[0]?.[1], "allow-once");
});

function positionalName(offer: ApprovalOffers["offers"][number], selected = false) {
  return `Granularity: positions${selected ? " (selected)" : ""} · ${JSON.stringify(offer.selector)}`;
}
void test("workspace command granularity uses distinct offers and once and deny stay exact", async (t) => {
  for (const decision of ["Deny", "Allow Once — this operation only"] as const) {
    await t.test(decision, async (child) => {
      const choices: DisplayedGrantChoice[] = [];
      const targets: string[] = [];
      const approval = {
        approvalId: "command",
        callId: "call",
        execution: consentExecution,
        mode: "always-ask" as const,
        reason: "always-ask" as const,
        rationale: "test",
        grantId: "grant",
        bindings: { action: "action", context: "context", policy: "policy", decision: "binding" },
        action: {
          executable: "/usr/bin/env",
          argv: ["src/a"],
          cwd: "/workspace",
          environment: [],
          redacted: false,
          truncated: false,
        },
      };
      const offers = consentOffers("command", true);
      const f = fixture(child, undefined, false, {
        initialCommandState: {
          settings: { mode: "always-ask", grants: [] },
          pendingApproval: approval,
        },
        commandPeer: {
          getCommandApprovalOffers: async () => offers,
          decideCommandApproval: async (_target, _decision, choice) => {
            assert.ok(choice);
            targets.push(_target.approvalId);
            choices.push(choice);
          },
          setCommandApprovalMode: async () => ({ mode: "always-ask", grants: [] }),
          revokeCommandGrant: async () => ({ mode: "always-ask", grants: [] }),
        },
      });
      await f.renderer.user.idle();
      const positional = offers.offers.filter((offer) => offer.id.startsWith("position-"));
      const first = positional[0];
      const second = positional[1];
      assert.ok(first && second);
      const a = f.renderer.screen.getByRole("button", { name: positionalName(first) });
      const b = f.renderer.screen.getByRole("button", { name: positionalName(second) });
      assert.notEqual(a.nodeId, b.nodeId);
      await f.click(positionalName(first));
      assert.ok(f.renderer.screen.getByRole("button", { name: positionalName(first, true) }));
      await f.click(positionalName(second));
      assert.ok(f.renderer.screen.getByRole("button", { name: positionalName(second, true) }));
      const next = { ...approval, approvalId: "second-command", callId: "second-call" };
      f.workspace.receiveNotification(
        encodeRpcNotification("runtime.command.approval.pending", next as unknown as ControlObject),
      );
      await f.click(decision);
      assert.equal(choices.length, 1);
      assert.equal(choices[0]?.offerId, "exact");
      await f.renderer.user.idle();
      await f.click(decision);
      assert.deepEqual(targets, ["command", "second-command"]);
      assert.equal(choices.length, 2);
    });
  }
});

function queuedCommand(id: string) {
  return {
    approvalId: id,
    callId: `call-${id}`,
    execution: consentExecution,
    mode: "always-ask" as const,
    reason: "always-ask" as const,
    rationale: `Check ${id}`,
    grantId: "grant",
    bindings: { action: "action", context: "context", policy: "policy", decision: `binding-${id}` },
    action: {
      executable: "/usr/bin/env",
      argv: [id],
      cwd: "/workspace",
      environment: [],
      redacted: false,
      truncated: false,
    },
  };
}

void test("external command settlement promotes the observing client's queued approval", async (t) => {
  const a = queuedCommand("A");
  const b = queuedCommand("B");
  const c = queuedCommand("C");
  const decisions: string[] = [];
  const settings = { mode: "always-ask" as const, grants: [] };
  const observer = fixture(t, undefined, false, {
    initialCommandState: { settings, pendingApproval: a },
    commandPeer: {
      decideCommandApproval: async (target) => {
        decisions.push(target.approvalId);
      },
      setCommandApprovalMode: async () => settings,
      revokeCommandGrant: async () => settings,
    },
  });
  const other = fixture(t, undefined, false, {
    initialCommandState: { settings, pendingApproval: a },
    commandPeer: {
      decideCommandApproval: async () => {
        observer.workspace.receiveNotification(
          encodeRpcNotification("runtime.command.approval.resolved", {
            approval: {
              approvalId: a.approvalId,
              callId: a.callId,
              execution: a.execution,
              binding: a.bindings.decision,
            },
            decision: "denied",
          }),
        );
      },
      setCommandApprovalMode: async () => settings,
      revokeCommandGrant: async () => settings,
    },
  });
  observer.workspace.receiveNotification(
    encodeRpcNotification("runtime.command.approval.pending", b),
  );
  observer.workspace.receiveNotification(
    encodeRpcNotification("runtime.command.approval.pending", c),
  );
  observer.workspace.receiveNotification(
    encodeRpcNotification("runtime.command.approval.resolved", {
      approval: {
        approvalId: c.approvalId,
        callId: c.callId,
        execution: c.execution,
        binding: c.bindings.decision,
      },
      decision: "cancelled",
    }),
  );
  await observer.renderer.user.idle();
  // A binding mismatch must not dismiss the displayed request.
  observer.workspace.receiveNotification(
    encodeRpcNotification("runtime.command.approval.resolved", {
      approval: {
        approvalId: a.approvalId,
        callId: a.callId,
        execution: a.execution,
        binding: "wrong",
      },
      decision: "denied",
    }),
  );
  await observer.renderer.user.idle();
  assert.match(observer.renderer.screen.captureText(), /call-A/u);
  await other.click("Deny this exact command");
  await observer.renderer.user.idle();
  assert.match(observer.renderer.screen.captureText(), /call-B/u);
  await observer.click("Deny this exact command");
  assert.deepEqual(decisions, ["B"]);
  assert.doesNotMatch(observer.renderer.screen.captureText(), /call-C/u);
});

void test("command reconciliation after a lost committed response does not queue B twice", async (t) => {
  const [a, b, c] = ["A", "B", "C"].map(queuedCommand);
  assert.ok(a && b && c);
  const decisions: string[] = [];
  const reasons: string[] = [];
  const settings = { mode: "always-ask" as const, grants: [] };
  const f = fixture(t, undefined, false, {
    initialCommandState: { settings, pendingApproval: a },
    requestCommandResync: (reason) => reasons.push(reason),
    commandPeer: {
      decideCommandApproval: async (target) => {
        decisions.push(target.approvalId);
        if (target.approvalId === "A") throw new Error("response lost after commit");
      },
      setCommandApprovalMode: async () => settings,
      revokeCommandGrant: async () => settings,
    },
  });
  for (const approval of [b, c])
    f.workspace.receiveNotification(
      encodeRpcNotification("runtime.command.approval.pending", approval),
    );
  await f.renderer.user.idle();
  await f.click("Deny this exact command");
  assert.deepEqual(reasons, ["command-decision-outcome-unknown"]);
  f.workspace.updateCommandState({ settings, pendingApproval: b }, { reconciled: true });
  await f.renderer.user.idle();
  assert.match(f.renderer.screen.captureText(), /call-B/u);
  await f.click("Deny this exact command");
  assert.match(f.renderer.screen.captureText(), /call-C/u);
  await f.click("Deny this exact command");
  assert.deepEqual(decisions, ["A", "B", "C"]);
});

void test("workspace failed consent reloads offers only after trusted reconciliation", async (t) => {
  let loads = 0;
  let decisions = 0;
  const reasons: string[] = [];
  const approval = fileConsent();
  const f = fixture(t, undefined, false, {
    initialApproval: approval,
    requestResync: (reason) => {
      reasons.push(reason);
    },
    approvalPeer: {
      stopSession: async () => undefined,
      getApprovalOffers: async () => {
        loads++;
        return consentOffers(approval.approvalId);
      },
      decideApproval: async () => {
        if (++decisions === 1) throw new Error("lost response");
      },
    },
  });
  await f.renderer.user.idle();
  await f.click("Allow Once — this operation only");
  const stale = f.captured.get("consent.file");
  assert.ok(stale);
  const staleConsent = f.staleOf("consent.file");
  assert.deepEqual(reasons, ["file-approval-decision-outcome-unknown"]);
  await staleConsent(stale);
  assert.equal(decisions, 1);
  f.workspace.updateSnapshot(f.initialSnapshot, f.frame, approval, f.target);
  await f.renderer.user.idle();
  assert.equal(loads, 2);
  await staleConsent(stale);
  assert.equal(decisions, 1);
  await f.click("Allow Once — this operation only");
  assert.equal(decisions, 2);
});

void test("workspace grants child revokes current grants and fences replacement migration", async (t) => {
  let snapshot: ProfileGrants = {
    profileId: "work",
    incarnation: "inc",
    epoch: 0,
    grants: [
      {
        id: "grant",
        schemaVersion: 1,
        profileId: "work",
        family: "file",
        selector: {
          family: "file",
          operations: ["read"],
          resource: { kind: "exact", path: "src/note" },
        },
        scope: { kind: "workspace", workspaceId: "workspace" },
        revision: 1,
        status: "active",
        source: "manual",
        createdAt: "now",
        createdByConsentId: "consent",
      },
    ],
    legacySources: ["one", "two"].map((sourceId) => ({
      sourceId,
      executable: "/bin/echo",
      directory: "/workspace",
      requireUserApproval: true,
      status: "configured",
    })),
  };
  const revoked: string[] = [];
  const migrated: string[] = [];
  const f = fixture(t, undefined, false, {
    profilePeer: {
      openWorkspace: async () => ({
        runtime: f.initialSnapshot,
        snapshotFrame: f.frame,
        profiles: [],
        providerLabel: "Synthetic",
        savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
      }),
      listProfileGrants: async () => snapshot,
      revokeProfileGrant: async (displayed, grant) => {
        assert.equal(displayed.epoch, 0);
        revoked.push(grant.id);
        snapshot = {
          ...snapshot,
          epoch: 1,
          grants: snapshot.grants.map((row) => ({
            ...row,
            status: "revoked",
            revision: 2,
            revokedAt: "now",
          })),
        };
        return snapshot;
      },
      migrateLegacyCommandGrant: async (_displayed, sourceId) => {
        migrated.push(sourceId);
        return snapshot;
      },
    },
  });
  await f.renderer.user.idle();
  await f.click("Profiles");
  await f.section("privacy");
  await f.click("Permissions → Grants");
  await f.click("Revoke grant");
  assert.deepEqual(revoked, ["grant"]);
  assert.equal(snapshot.grants[0]?.status, "revoked");
  assert.match(f.renderer.screen.captureText(), /Source: manual/u);
  await f.click("Migrate legacy one");
  f.held.add("profile.grants.activate");
  await f.click("Confirm legacy migration");
  const stale = f.captured.get("profile.grants.activate");
  assert.ok(stale);
  const staleGrants = f.staleOf("profile.grants.activate");
  await f.click("Migrate legacy two");
  await staleGrants(stale);
  assert.deepEqual(migrated, []);
  await f.click("Back to Profile Settings");
  await f.click("Close editor");
  await f.click("Stop");
  assert.equal(f.stops.length, 1);
  assert.deepEqual(f.stops[0]?.[2], consentExecution);
});

void test("starter risk and effective grants remain visible before use", async (t) => {
  let confirms = 0;
  const starters: string[] = [];
  const f = fixture(t, undefined, false, {
    profilePeer: {
      createProfile: (name, starter) => {
        assert.ok(starter);
        starters.push(starter);
        return createProfileEditorPeer(f.catalog, "settings-host").createProfile(name);
      },
      getStarterOffer: async (profileId): Promise<StarterOffer> => ({
        id: "starter-offer",
        profileId,
        workspaceId: "workspace",
        incarnation: "inc",
        epoch: 0,
        starter: "General",
        risk: "Reads disclose data; source writes alter files.",
        selectors: [
          { family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } },
        ],
      }),
      confirmStarter: async (offer) => {
        confirms++;
        return {
          profileId: offer.profileId,
          incarnation: "inc",
          epoch: 1,
          legacySources: [],
          grants: [],
        };
      },
    },
  });
  await f.renderer.user.idle();
  await f.click("Profiles");
  await f.section("profiles");
  await f.click("Create General starter");
  assert.deepEqual(starters, ["General"]);
  assert.equal(confirms, 0);
  assert.match(f.renderer.screen.captureText(), /Risk: Reads disclose data/u);
  assert.match(f.renderer.screen.captureText(), /Effective local grants: none/u);
  await f.click("Skip starter grants");
  assert.equal(confirms, 0);
  assert.match(f.renderer.screen.captureText(), /no local grants created/u);
  await f.click("Create General starter");
  await f.click("Confirm starter grants");
  assert.equal(confirms, 1);
  assert.match(f.renderer.screen.captureText(), /Runtime confirmed starter setup/u);
});

for (const origin of ["parent", "child"] as const) {
  for (const mode of ["full", "minimal"] as const) {
    for (const [label, decision] of [
      ["Deny", "deny"],
      ["Allow Once — this operation only", "allow-once"],
      ["Always allow for this Workspace — workspace", "always-workspace"],
      ["Always Allow — this profile in all workspaces", "always-all"],
    ] as const) {
      void test(`${mode} workspace ${origin} MCP approval executes ${decision}`, async (child) => {
        const target: McpApproval = {
          approvalId: "mcp",
          binding: "binding",
          execution:
            origin === "child" ? { ...consentExecution, runId: "child-run" } : consentExecution,
          tool: "read",
          arguments: { path: "note" },
          selector: {
            family: "mcp",
            serverIdentity: "server",
            tool: "read",
            schemaBinding: "schema",
            argumentsDigest: "digest",
          },
        };
        const decisions: string[] = [];
        const offers = consentOffers("mcp");
        offers.offers = offers.offers.map((offer) => ({ ...offer, selector: target.selector }));
        const f = fixture(child, undefined, false, {
          presentationMode: mode,
          mcpPeer: {
            getMcpApprovalOffers: async () => offers,
            decideMcpApproval: async (approval, choice) => {
              assert.deepEqual(approval, target);
              decisions.push(choice);
            },
          },
        });
        if (origin === "child") {
          const identity = {
            runtimeId: "settings-runtime",
            historyId: "settings-history",
            sessionId: "settings-session",
          };
          f.workspace.updateQueue({
            epoch: "children",
            cursor: "1",
            providerCapacity: 1,
            paused: false,
            mode: "fifo",
            controller: null,
            approvals: [],
            waitingApprovals: [],
            rows: [],
            children: [
              {
                parent: {
                  identity,
                  submissionId: "settings-submission",
                  execution: consentExecution,
                },
                child: {
                  identity: { ...identity, sessionId: "child-session" },
                  submissionId: "child-submission",
                  execution: target.execution,
                },
                roleLabel: "Reviewer",
                lifecycle: "running",
                outcome: null,
                retirement: "active",
              },
            ],
          });
        }
        f.workspace.receiveNotification(
          encodeRpcNotification("runtime.mcp.approval.pending", target as unknown as ControlObject),
        );
        assert.deepEqual(parseMcpApprovalPending(target), target);
        await f.renderer.user.idle();
        assert.match(f.renderer.screen.captureText(), /MCP tool approval/u);
        if (origin === "child")
          assert.match(
            f.renderer.screen.captureText(),
            /Child Reviewer · parent run settings-run · admitted profile work/u,
          );
        for (const name of [
          "Deny",
          "Allow Once — this operation only",
          "Always allow for this Workspace — workspace",
          "Always Allow — this profile in all workspaces",
        ])
          assert.ok(f.renderer.screen.getByRole("button", { name }));
        await f.click(label);
        if (decision === "always-all") {
          assert.equal(decisions.length, 0);
          await f.click("Confirm high-risk persistent grant");
        }
        assert.deepEqual(decisions, [decision]);
      });
    }
  }
}

void test("settled MCP approvals admit the next target and fence old controls", async (t) => {
  for (const resolution of ["stopped", "resolved-elsewhere"] as const) {
    await t.test(resolution, async (child) => {
      const target: McpApproval = {
        approvalId: "first-mcp",
        binding: "binding",
        execution: consentExecution,
        tool: "read",
        arguments: { path: "first" },
        selector: {
          family: "mcp",
          serverIdentity: "server",
          tool: "read",
          schemaBinding: "schema",
          argumentsDigest: "first",
        },
      };
      const decisions: string[] = [];
      const f = fixture(child, undefined, false, {
        mcpPeer: {
          getMcpApprovalOffers: async () => consentOffers("mcp"),
          decideMcpApproval: async (approval) => {
            decisions.push(approval.approvalId);
          },
        },
      });
      const notice = (method: string, params: unknown) =>
        f.workspace.receiveNotification(encodeRpcNotification(method, params as ControlObject));
      notice("runtime.mcp.approval.pending", target);
      await f.renderer.user.idle();
      f.held.add("consent.mcp");
      await f.click("Allow Once — this operation only");
      const stale = f.captured.get("consent.mcp");
      assert.ok(stale);
      const staleConsent = f.staleOf("consent.mcp");
      const overlapping = {
        ...target,
        approvalId: "overlapping-mcp",
        arguments: { path: "overlapping" },
        selector: { ...target.selector, argumentsDigest: "overlapping" },
      };
      if (resolution === "resolved-elsewhere") notice("runtime.mcp.approval.pending", overlapping);
      if (resolution === "stopped") {
        notice("runtime.session.terminal", {
          identity: f.target.identity,
          execution: f.target.execution,
          submissionId: f.target.submissionId,
          status: "stopped",
          snapshot: {},
        });
        notice("runtime.session.stop.state", {
          snapshot: {
            activeStop: {
              ...f.target,
              submissionId: "next-submission",
              execution: { ...f.target.execution, runId: "next-run" },
            },
          },
        });
      } else {
        for (const [index, kind] of ["approval.waiting", "approval.resolved"].entries())
          notice("runtime.session.event", {
            frame: `${JSON.stringify({
              kind: "event",
              version: { major: 1, minor: 0 },
              identity: f.target.identity,
              cursor: String(index + 1),
              event: {
                kind,
                clientId: "private-user",
                submissionId: f.target.submissionId,
                approvalId: target.approvalId,
                execution: f.target.execution,
                ...(kind === "approval.resolved" ? { decision: "approved" } : {}),
              },
            })}\n`,
          });
      }
      if (resolution === "resolved-elsewhere") {
        await f.renderer.user.idle();
        await staleConsent(stale);
        assert.deepEqual(decisions, []);
        f.held.delete("consent.mcp");
        await f.click("Allow Once — this operation only");
        assert.deepEqual(decisions, ["overlapping-mcp"]);
      }
      const next = {
        ...target,
        execution:
          resolution === "stopped" ? { ...target.execution, runId: "next-run" } : target.execution,
        approvalId: "next-mcp",
        arguments: { path: "next" },
        selector: { ...target.selector, argumentsDigest: "next" },
      };
      notice("runtime.mcp.approval.pending", next);
      await f.renderer.user.idle();
      await staleConsent(stale);
      assert.deepEqual(decisions, resolution === "resolved-elsewhere" ? ["overlapping-mcp"] : []);
      assert.match(f.renderer.screen.captureText(), /next/u);
      await f.click("Allow Once — this operation only");
      assert.deepEqual(
        decisions,
        resolution === "resolved-elsewhere" ? ["overlapping-mcp", "next-mcp"] : ["next-mcp"],
      );
    });
  }
});

void test("MCP lost decision response reloads trusted offers and rotates controls", async (t) => {
  const target: McpApproval = {
    approvalId: "mcp-recovery",
    binding: "binding",
    execution: consentExecution,
    tool: "read",
    arguments: { path: "note" },
    selector: {
      family: "mcp",
      serverIdentity: "server",
      tool: "read",
      schemaBinding: "schema",
      argumentsDigest: "digest",
    },
  };
  let loads = 0;
  const decisions: DisplayedGrantChoice[] = [];
  const f = fixture(t, undefined, false, {
    mcpPeer: {
      getMcpApprovalOffers: async () => ({
        ...consentOffers("mcp"),
        revision: `revision-${++loads}`,
      }),
      decideMcpApproval: async (_approval, _decision, choice) => {
        assert.ok(choice);
        decisions.push(choice);
        if (decisions.length === 1) throw new Error("response lost");
      },
    },
  });
  f.workspace.receiveNotification(
    encodeRpcNotification("runtime.mcp.approval.pending", target as unknown as ControlObject),
  );
  await f.renderer.user.idle();
  await f.click("Allow Once — this operation only");
  const stale = f.captured.get("consent.mcp");
  assert.ok(stale);
  const staleConsent = f.staleOf("consent.mcp");
  assert.equal(loads, 2);
  await staleConsent(stale);
  assert.equal(decisions.length, 1, "failed controls cannot replay");
  await f.click("Allow Once — this operation only");
  assert.equal(decisions.length, 2);
  assert.equal(decisions[1]?.displayed.revision, "revision-2");
  assert.doesNotMatch(f.renderer.screen.captureText(), /MCP tool approval/u);
});

for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} remote child consent resolution advances pending siblings`, async (t) => {
    const decisions: string[] = [];
    const f = fixture(t, undefined, false, {
      presentationMode: mode,
      mcpPeer: {
        getMcpApprovalOffers: async () => consentOffers("mcp"),
        decideMcpApproval: async (approval) => {
          decisions.push(approval.approvalId);
        },
      },
    });
    const children = ["first", "second", "third"].map((id) => ({
      parent: {
        identity: f.target.identity,
        submissionId: f.target.submissionId,
        execution: f.target.execution,
      },
      child: {
        identity: { ...f.target.identity, sessionId: `${id}-session` },
        submissionId: `${id}-submission`,
        execution: { ...consentExecution, runId: `${id}-run` },
      },
      roleLabel: id,
      lifecycle: "running" as const,
      outcome: null,
      retirement: "active" as const,
    }));
    f.workspace.updateQueue({
      epoch: "children",
      cursor: "1",
      providerCapacity: 1,
      paused: false,
      mode: "fifo",
      controller: null,
      approvals: [],
      waitingApprovals: [],
      rows: [],
      children,
    });
    const notice = (method: string, params: unknown) =>
      f.workspace.receiveNotification(encodeRpcNotification(method, params as ControlObject));
    for (const child of children) {
      const target: McpApproval = {
        approvalId: child.roleLabel,
        binding: `${child.roleLabel}-binding`,
        execution: child.child.execution,
        tool: "read",
        arguments: { path: `${child.roleLabel}-only.txt` },
        selector: {
          family: "mcp",
          serverIdentity: "server",
          tool: "read",
          schemaBinding: "schema",
          argumentsDigest: child.roleLabel,
        },
      };
      notice("runtime.mcp.approval.pending", target);
    }
    await f.renderer.user.idle();
    assert.match(f.renderer.screen.captureText(), /first-only.txt/u);
    for (const index of [1, 0]) {
      const child = children[index];
      assert.ok(child);
      notice("runtime.session.event", {
        frame: `${JSON.stringify({
          kind: "event",
          version: { major: 1, minor: 0 },
          identity: child.child.identity,
          cursor: "1",
          event: {
            kind: "approval.resolved",
            decision: "approved",
            clientId: "private-user",
            submissionId: child.child.submissionId,
            approvalId: child.roleLabel,
            execution: child.child.execution,
          },
        })}\n`,
      });
    }
    await f.renderer.user.idle();
    assert.match(f.renderer.screen.captureText(), /third-only.txt/u);
    assert.doesNotMatch(f.renderer.screen.captureText(), /first-only.txt|second-only.txt/u);
    await f.click("Allow Once — this operation only");
    assert.deepEqual(decisions, ["third"]);
    assert.doesNotMatch(f.renderer.screen.captureText(), /MCP tool approval/u);
    await f.activate("workspace.stop");
    assert.deepEqual(f.stops, [[f.target.identity, f.target.submissionId, f.target.execution]]);
  });
}
