import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { ComponentTestRendererException, testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import type { RemoteWorkspaceSnapshot } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  ProfileDraftCatalog,
  type ProfileDraftSaveResult,
} from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor, type ProfileEditorPeer } from "./editor.tsx";
import { createClientWorkspace } from "../app/client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();
await prepareReactSurfaces();

function boundedNativeDiagnostic(context: TestContext, text: string | undefined): void {
  const diagnostic = text ?? "Native profile diagnostic unavailable";
  // Full failure scenes can exhaust the supervisor's output budget before cleanup.
  context.diagnostic(
    diagnostic.length <= 16_384
      ? diagnostic
      : `${diagnostic.slice(0, 8_192)}\n[scene diagnostic truncated]\n${diagnostic.slice(-8_192)}`,
  );
}

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: {
    kind: "object",
    fields: { theme: { kind: "string", required: true } },
  },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

void test("local profile editor guards whole-profile edits without reopening completed drafts", async () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true }, ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS },
      },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  assert.equal(catalog.createProfile("layout", "Original").status, "created");
  const peer = createProfileEditorPeer(catalog, "editor");
  assert.ok(peer.openProfileEditor && peer.setSidebarLayout && peer.saveProfileEditor);
  assert.ok(peer.discardProfileEditor && peer.getProfileEditorState);
  const opened = await peer.openProfileEditor("layout");
  assert.ok("result" in opened);
  assert.equal(opened.result.status, "opened");
  const original = peer.getProfileEditorState("layout")?.guard;
  assert.ok(original);
  await peer.updateDraftName?.("layout", "Renamed");
  const staleSave = await peer.saveProfileEditor("layout", original);
  assert.ok("result" in staleSave);
  assert.equal(staleSave.result.status, "conflict");
  assert.equal(catalog.getDraftName("observer", "layout"), "Original");
  const renamed = peer.getProfileEditorState("layout");
  assert.ok(renamed?.guard);
  assert.equal(renamed.nameChanged, true);
  const updated = await peer.setSidebarLayout("layout", renamed.guard, {
    version: 1,
    modules: [
      { key: "core.runtime-context", visible: false, side: "right", position: 0, expanded: false },
    ],
  });
  assert.ok("result" in updated);
  assert.equal(updated.result.status, "updated");
  const edited = peer.getProfileEditorState("layout");
  assert.ok(edited?.guard);
  assert.deepEqual(edited.changedSections, ["appearance"]);
  assert.equal(edited.nameChanged, true);
  const saved = await peer.saveProfileEditor("layout", edited.guard);
  assert.ok("result" in saved);
  assert.equal(saved.result.status, "saved");
  assert.equal(peer.getProfileEditorState("layout")?.guard, null);
  assert.equal(catalog.getDraft("editor", "layout"), undefined);
  assert.equal(catalog.getDraftName("observer", "layout"), "Renamed");
  await peer.openProfileEditor("layout");
  const reopened = peer.getProfileEditorState("layout")?.guard;
  assert.ok(reopened);
  assert.notEqual(reopened.lifetime, edited.guard.lifetime);
  const discarded = await peer.discardProfileEditor("layout", reopened);
  assert.ok("result" in discarded);
  assert.equal(discarded.result.status, "discarded");
  assert.equal(catalog.getDraft("editor", "layout"), undefined);
  const repeated = await peer.discardProfileEditor("layout", reopened);
  assert.ok("result" in repeated);
  assert.equal(repeated.result.status, "unavailable");
});

async function deleteBarrier(promise: Promise<unknown>, phase: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Delete observation timed out: ${phase}`)), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readyEditor(editor: ReturnType<typeof createProfileEditor>): Promise<void> {
  if (editor.appearancePreview()) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = editor.source.subscribe(() => {
      if (!editor.appearancePreview()) return;
      unsubscribe();
      resolve();
    });
  });
}

function available(
  id: string,
  displayName: string,
  revision: string,
  sections: ProfileDefinition["sections"],
): ProfileEntry {
  return { status: "available", definition: { id, displayName, revision, sections } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function theme(catalog: ProfileDraftCatalog, clientId: string, profileId: string): string {
  const value = catalog.resolve(clientId, profileId).sections.appearance.values["theme"];
  if (typeof value !== "string") throw new TypeError("resolved appearance theme is unavailable");
  return value;
}

function selectedProfileSnapshot(
  profile: ProfileDefinition,
  profiles: readonly ProfileDefinition[],
): RemoteWorkspaceSnapshot {
  const snapshotFrame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "profile-editor-native-test",
        historyId: "profile-editor",
        sessionId: profile.id,
      },
      cursor: "0",
      state: {
        submissions: [],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "quiescent",
      },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(snapshotFrame, []);
  if (replay.status !== "applied") throw new Error("profile selector snapshot was rejected");
  return {
    savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
    snapshotFrame,
    runtime: {
      connection: "connected",
      profile: { id: profile.id, label: profile.displayName },
      projection: replay.projection,
      transcript: [],
    },
    profiles: profiles.map(({ id, displayName, revision }) => ({
      id,
      label: displayName,
      revision,
    })),
    providerLabel: "test provider",
  };
}

function updateTheme(
  catalog: ProfileDraftCatalog,
  clientId: string,
  profileId: string,
  value: "light" | "dark" | "solarized",
): void {
  const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
  catalog.updateDraft(clientId, profileId, {
    ...draft.sections,
    appearance: {
      ...draft.sections.appearance,
      local: { ...draft.sections.appearance?.local, theme: value },
    },
  });
}

function diagnosticControl(
  match: ReturnType<ReturnType<typeof testRender>["screen"]["queryByRole"]>,
) {
  return match === null
    ? null
    : {
        nodeId: match.nodeId,
        role: match.role,
        name: match.name,
        bounds: match.node?.bounds,
        state: match.node?.state,
      };
}

function assertThemeFocus(context: TestContext, renderer: ReturnType<typeof testRender>): void {
  const target = renderer.screen.getByRole("switch", { name: "Dark appearance" });
  const focus = renderer.screen.queryFocused();
  boundedNativeDiagnostic(
    context,
    JSON.stringify({
      phase: "theme pointer settled before Enter",
      viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
      focus,
      control: diagnosticControl(target),
    }),
  );
  assert.equal(focus, target.nodeId, "theme switch must retain focus before keyboard toggle");
}

function assertAction(
  result: Awaited<ReturnType<ReturnType<typeof testRender>["user"]["clickTarget"]>>,
  route: "keyboard" | "pointer",
  commandId: string,
): void {
  if (!result.ok)
    throw new Error(
      `${result.error.code}: ${result.error.cause?.message ?? "interaction failed"}; ${JSON.stringify(result.error, ["code", "operation", "expected", "received", "cause", "name", "message"]).slice(0, 4096)}`,
    );
  assert.equal(result.value.route, route);
  assert.equal(result.value.command?.commandId, commandId);
  assert.equal(
    route === "pointer" ? result.value.pointer?.activated : result.value.keyboard?.handled,
    true,
  );
}

function requiredAction(
  actions: Readonly<Record<string, (() => void | Promise<void>) | undefined>>,
  commandId: string,
): () => void | Promise<void> {
  const action = actions[commandId];
  if (action === undefined) throw new Error(`missing workspace action: ${commandId}`);
  return action;
}

void test("profile editor keeps create and save controls reachable in short viewports", async (context) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-viewport-"));
  context.after(() => rmSync(temporary, { recursive: true, force: true }));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  const catalog = openPrivateProfileCatalog({
    profiles: new Map(),
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
    stateDirectory,
    workspaceDirectory,
  });
  const createdWork = catalog.createProfile(randomUUID(), "Work", {
    appearance: { local: { theme: "light" } },
  });
  if (createdWork.status !== "created") throw new Error(createdWork.error);
  const workProfile = createdWork.profile;
  const editorClient = "short-viewport-editor";
  const profileCommandIds = new Map<string, string>();
  const actions: Record<string, () => void | Promise<void>> = {};
  let editor: ReturnType<typeof createProfileEditor>;
  let createdProfileId: string | undefined;
  let copyId: string | undefined;
  function addProfileSelection(profileId: string): string {
    let commandId = profileCommandIds.get(profileId);
    if (commandId === undefined) {
      commandId = `profile.select.${randomUUID()}`;
      profileCommandIds.set(profileId, commandId);
    }
    actions[commandId] = () => editor.selectProfile(profileId);
    return commandId;
  }

  const peer: ProfileEditorPeer = {
    ...createProfileEditorPeer(catalog, editorClient),
    listProfiles: () =>
      catalog.listProfiles().map(({ id, displayName }) => ({ id, label: displayName })),
    profileCommandId: (profileId) => addProfileSelection(profileId),
    async selectProfile(profileId) {
      const entry = catalog.loadProfile(profileId);
      if (entry?.status !== "available") throw new Error("selected profile is unavailable");
      catalog.openDraft(editorClient, profileId);
      return selectedProfileSnapshot(entry.definition, catalog.listProfiles());
    },
    createProfile(displayName) {
      const result = catalog.createProfile(randomUUID(), displayName);
      if (result.status === "created") {
        createdProfileId = result.profile.id;
        addProfileSelection(result.profile.id);
      }
      return result;
    },
    saveDraftAsCopy(sourceProfileId, displayName) {
      const result = catalog.saveDraftAsCopy(
        editorClient,
        sourceProfileId,
        randomUUID(),
        displayName,
      );
      if (result.status === "copied") {
        copyId = result.profile.id;
        addProfileSelection(result.profile.id);
      }
      return result;
    },
  };
  editor = createProfileEditor(
    { id: workProfile.id, label: workProfile.displayName },
    peer,
    () => {},
  );
  catalog.listProfiles().forEach(({ id }) => addProfileSelection(id));
  Object.assign(actions, {
    "profile.editor.open": (input?: UIActionContext) =>
      editor.actions["profile.editor.open"]?.(input),
    "profile.select.open": () => editor.openProfileOptions(),
    "profile.select.close": () => editor.closeProfileOptions(),
    "profile.section.toggle": () => editor.toggleCompactSection(),
    "profile.theme.toggle": () => editor.toggleTheme(),
    "profile.discard": () => editor.discard(),
    "profile.save": () => editor.save(),
    "profile.create": () => editor.create(),
    "profile.copy": () => editor.saveAsCopy(),
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(editor.source, {
      viewport: { columns: 98, rows: 25 },
      actions,
    });
  } catch (cause) {
    editor.dispose();
    throw cause;
  }

  function assertReachable(
    role: "button" | "textbox" | "switch",
    name: string,
    columns: number,
    rows: number,
  ): void {
    const bounds = renderer.screen.getByRole(role, { name }).node?.bounds;
    assert.ok(bounds, `${name} has no native accessible bounds at ${columns}x${rows}`);
    assert.ok(
      bounds.column >= 0 &&
        bounds.row >= 0 &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.column + bounds.width <= columns &&
        bounds.row + bounds.height <= rows,
      `${name} is outside the ${columns}x${rows} viewport`,
    );
  }

  function assertPrimaryControls(columns: number, rows: number): void {
    assertReachable("textbox", "New profile name", columns, rows);
    assertReachable("button", "Create profile", columns, rows);
    assertReachable("button", "Save ALL profile changes", columns, rows);
    assertReachable("button", "Discard ALL profile changes", columns, rows);
    assertReachable("button", "Save as copy", columns, rows);
  }

  async function enterName(value: string): Promise<void> {
    const input = await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "New profile name" }),
    );
    assert.ok(input.ok);
    const filled = await renderer.user.fill(value);
    assert.ok(filled.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 98);
    assert.equal(renderer.native.applied.rows, 25);
    assertPrimaryControls(98, 25);

    const tallResize = await renderer.user.resize({ columns: 148, rows: 41 });
    assert.ok(tallResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 148);
    assert.equal(renderer.native.applied.rows, 41);
    assertPrimaryControls(148, 41);
    assertReachable("button", "Saved profiles", 148, 41);
    assertReachable("switch", "Dark appearance", 148, 41);

    const openProfiles = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Saved profiles" }),
    );
    assertAction(openProfiles, "pointer", "profile.select.open");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const selectWork = await renderer.user.clickTarget(
      renderer.screen.getByRole("option", { name: "Work" }),
    );
    const workCommandId = profileCommandIds.get(workProfile.id);
    assert.ok(workCommandId);
    assertAction(selectWork, "pointer", workCommandId);
    await renderer.user.idle();
    await editor.source.whenIdle();

    const showAuth = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Show authentication controls" }),
    );
    assertAction(showAuth, "pointer", "profile.section.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assertReachable("textbox", "Auth reference follow source ID", 148, 41);
    assertReachable("button", "Follow auth references", 148, 41);
    assertPrimaryControls(148, 41);

    const showAppearance = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Show appearance controls" }),
    );
    assertAction(showAppearance, "pointer", "profile.section.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assertReachable("switch", "Dark appearance", 148, 41);
    assertReachable("textbox", "Appearance follow source ID", 148, 41);

    await enterName("Fresh profile");
    const create = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Create profile" }),
    );
    assertAction(create, "pointer", "profile.create");
    await renderer.screen.waitForText(/Profile created/u);
    await editor.source.whenIdle();
    assert.ok(createdProfileId);
    const createdId = createdProfileId;
    assert.equal(createdId.length, 36);
    assert.ok(catalog.listProfiles().some(({ id }) => id === createdId));
    assert.ok(renderer.screen.captureText().includes("Profile: Fresh profile"));
    assert.equal(theme(catalog, "profile-observer", createdId), "light");
    assert.equal(theme(catalog, "profile-observer", workProfile.id), "light");

    const toggle = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    assertAction(toggle, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, createdId), "dark");
    assert.equal(theme(catalog, "profile-observer", createdId), "light");

    const tallSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(tallSave, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await editor.source.whenIdle();
    assert.equal(theme(catalog, "profile-observer", createdId), "dark");

    assert.equal(catalog.getDraft(editorClient, createdId), undefined);
    const reopenTall = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Open profile editor" }),
    );
    assertAction(reopenTall, "pointer", "profile.editor.open");
    await renderer.user.idle();
    const revertTallDraft = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    assertAction(revertTallDraft, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const discardTallDraft = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Discard ALL profile changes" }),
    );
    assertAction(discardTallDraft, "pointer", "profile.discard");
    await renderer.screen.waitForText(/Discarded ALL profile changes/u);
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, createdId), "dark");
    assert.equal(catalog.getDraft(editorClient, createdId), undefined);
    assert.ok(renderer.screen.captureText().includes("Appearance: dark"));
    assert.equal(editor.appearancePreview()?.theme, "dark");
    const reopenCopy = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Open profile editor" }),
    );
    assertAction(reopenCopy, "pointer", "profile.editor.open");
    await renderer.user.idle();

    await enterName("Work copy");
    const tallCopy = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save as copy" }),
    );
    assertAction(tallCopy, "pointer", "profile.copy");
    await renderer.screen.waitForText(/Saved as copy/u);
    await editor.source.whenIdle();
    assert.ok(copyId);
    const savedCopyId = copyId;
    assert.equal(savedCopyId.length, 36);
    assert.ok(catalog.listProfiles().some(({ id }) => id === savedCopyId));
    assert.equal(renderer.screen.captureText().includes("Profile: Work copy"), true);
    assert.equal(theme(catalog, "profile-observer", savedCopyId), "dark");

    const compactResize = await renderer.user.resize({ columns: 40, rows: 20 });
    assert.ok(compactResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 20);
    assertPrimaryControls(40, 20);
    assert.ok(renderer.screen.captureText().includes("Profile: Work copy"));
    assert.ok(renderer.screen.captureText().includes("Appearance: dark"));

    const wideResize = await renderer.user.resize({ columns: 100, rows: 32 });
    assert.ok(wideResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 32);
    assertPrimaryControls(100, 32);
    assert.ok(renderer.screen.captureText().includes("Profile: Work copy"));

    const wideEdit = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    assertAction(wideEdit, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const wideSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(wideSave, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await editor.source.whenIdle();
    assert.equal(theme(catalog, "profile-observer", savedCopyId), "light");
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          focus: renderer.screen.queryFocused(),
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    editor.dispose();
  }

  assert.equal(renderer.snapshot.status, "disposed");
});

void test("profile edits remain temporary and save conflicts retain drafts", async (context) => {
  const profiles = new Map<string, ProfileEntry>([
    [
      "theme-base",
      available("theme-base", "Shared appearance", "theme-1", {
        appearance: { local: { theme: "light" } },
      }),
    ],
    [
      "profile-work",
      available("profile-work", "Work", "work-1", {
        appearance: { source: { kind: "follow", profileId: "theme-base", section: "appearance" } },
      }),
    ],
    [
      "profile-personal",
      available("profile-personal", "Personal", "personal-1", {
        appearance: { local: { theme: "light" } },
      }),
    ],
  ]);
  const catalog = new ProfileDraftCatalog({
    profiles,
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const editorClient = "editor-client";
  const concurrentClient = "concurrent-client";
  catalog.openDraft(concurrentClient, "profile-work");

  let delayNextSave = false;
  let releaseDelayedSave: (() => void) | undefined;
  const conflictEntered = deferred<void>();
  let conflictReached = false;
  let conflictResult: ProfileDraftSaveResult | undefined;
  let conflictPhase = "before delayed conflict";
  let nativeConflictResult: Parameters<typeof assertAction>[0] | undefined;
  let nativeConflictError: unknown;
  let pendingConflict:
    | Promise<{ result: Parameters<typeof assertAction>[0] } | { error: unknown }>
    | undefined;
  async function conflictBarrier<T>(promise: Promise<T>, phase: string): Promise<T> {
    conflictPhase = phase;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Delayed conflict barrier timed out: ${phase}`)),
            2000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function observeConflict(phase: string): Promise<void> {
    if (!pendingConflict) return;
    const outcome = await conflictBarrier(pendingConflict, phase);
    if ("error" in outcome) throw outcome.error;
    assertAction(outcome.result, "pointer", "profile.save");
    pendingConflict = undefined;
  }
  const peer: ProfileEditorPeer = {
    openDraft: (profileId) => {
      catalog.openDraft(editorClient, profileId);
    },
    resolveDraft: (profileId) => catalog.resolve(editorClient, profileId),
    hasUnsavedChanges: (profileId) => catalog.hasUnsavedChanges(editorClient, profileId),
    setAppearanceTheme: (profileId, value) => updateTheme(catalog, editorClient, profileId, value),
    discardDraft: (profileId) => catalog.discardDraft(editorClient, profileId),
    saveDraft(profileId) {
      const result = catalog.saveDraft(editorClient, profileId);
      if (!delayNextSave) return result;
      delayNextSave = false;
      const response = deferred<ProfileDraftSaveResult>();
      releaseDelayedSave = () => {
        response.resolve(result);
      };
      conflictResult = result;
      conflictReached = true;
      conflictEntered.resolve();
      return response.promise;
    },
    createProfile: (displayName) => catalog.createProfile("profile-created", displayName),
    saveDraftAsCopy: (sourceProfileId, displayName) =>
      catalog.saveDraftAsCopy(editorClient, sourceProfileId, "profile-copy", displayName),
  };
  const editor = createProfileEditor({ id: "profile-work", label: "Work" }, peer, () => {});
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(editor.source, {
      viewport: { columns: 40, rows: 28 },
      actions: {
        "profile.theme.toggle": () => editor.toggleTheme(),
        "profile.discard": () => editor.discard(),
        "profile.save": () => editor.save(),
      },
    });
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure:
          cause instanceof ComponentTestRendererException
            ? { name: cause.name, error: cause.error }
            : {
                name: cause instanceof Error ? cause.name : typeof cause,
                message: cause instanceof Error ? cause.message : null,
              },
        viewport: { columns: 40, rows: 28 },
        frame: null,
        publicBounds: null,
        nativeGeometry: null,
      }),
    );
    editor.dispose();
    throw cause;
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    const initialFrame = renderer.screen.captureText();
    assert.ok(initialFrame.includes("Profile: Work"), initialFrame);
    assert.ok(initialFrame.includes("ID: profile-work"), initialFrame);
    assert.ok(initialFrame.includes("Appearance: light"), initialFrame);
    assert.ok(initialFrame.includes("inherited from theme-base"), initialFrame);
    const sharedSwitch = renderer.screen.getByRole("switch", { name: "Dark appearance" });

    const firstPointer = await renderer.user.clickTarget(sharedSwitch);
    assertAction(firstPointer, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Appearance: dark"));
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    assert.equal(theme(catalog, "observer", "profile-work"), "light");
    assert.equal(
      catalog.resolve(editorClient, "profile-work").sections.appearance.provenance["/theme"]?.kind,
      "draft",
    );

    assertThemeFocus(context, renderer);
    const keyboard = await renderer.user.keyboard({ key: "Enter" });
    assertAction(keyboard, "keyboard", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Appearance: light"));
    const secondPointer = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    assertAction(secondPointer, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Appearance: dark"));
    assert.equal(theme(catalog, "observer", "profile-work"), "light");

    updateTheme(catalog, concurrentClient, "profile-work", "solarized");
    assert.equal(catalog.saveDraft(concurrentClient, "profile-work").status, "saved");
    assert.equal(theme(catalog, "observer", "profile-work"), "solarized");

    const conflictSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(conflictSave, "pointer", "profile.save");
    await renderer.screen.waitForText(/Save conflict/u);
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Save conflict"));
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");

    delayNextSave = true;
    const lateConflictSave = renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    pendingConflict = lateConflictSave.then(
      (result) => {
        nativeConflictResult = result;
        return { result };
      },
      (error: unknown) => {
        nativeConflictError = error;
        return { error };
      },
    );
    await conflictBarrier(
      Promise.race([
        conflictEntered.promise,
        pendingConflict.then((outcome) => {
          if (conflictReached) return;
          if ("error" in outcome) throw outcome.error;
          assertAction(outcome.result, "pointer", "profile.save");
          throw new Error("Native save completed before delayed conflict entry");
        }),
      ]),
      "peer computed Work conflict and installed withheld response",
    );
    assert.equal(conflictResult?.status, "conflict");
    assert.equal(theme(catalog, "observer", "profile-work"), "solarized");
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);
    assert.ok(releaseDelayedSave);
    editor.updateSelectedProfile({ id: "profile-personal", label: "Personal" });
    releaseDelayedSave();
    await observeConflict("original native Save click consumed old Work conflict after switch");
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Profile: Personal"));
    assert.ok(!renderer.screen.captureText().includes("Save conflict"));

    const personalSwitch = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    assertAction(personalSwitch, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const personalSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(personalSave, "pointer", "profile.save");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Saved"), renderer.screen.captureText());
    assert.equal(theme(catalog, "observer", "profile-personal"), "dark");

    await renderer.user.idle();
    await editor.source.whenIdle();
    const selectedFrame = renderer.screen.captureText();
    assert.ok(selectedFrame.includes("Profile: Personal"), selectedFrame);
    assert.ok(selectedFrame.includes("Appearance: dark"), selectedFrame);
    assert.ok(selectedFrame.includes("Saved"), selectedFrame);
    assert.ok(!selectedFrame.includes("Save conflict"), selectedFrame);

    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    const discard = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Discard ALL profile changes" }),
    );
    assertAction(discard, "pointer", "profile.discard");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Appearance: solarized"));
    assert.equal(theme(catalog, "observer", "profile-work"), "solarized");

    const workDraft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(workDraft);
    catalog.updateDraft(editorClient, "profile-work", {
      ...workDraft.sections,
      appearance: {
        ...workDraft.sections.appearance,
        source: { kind: "follow", profileId: "profile-work", section: "appearance" },
      },
    });
    const rejected = catalog.resolve(editorClient, "profile-work");
    assert.ok(rejected.draftError);
    assert.equal(theme(catalog, editorClient, "profile-work"), "solarized");
    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    await renderer.user.idle();
    await editor.source.whenIdle();
    const rejectedFrame = renderer.screen.captureText();
    assert.ok(rejectedFrame.includes("Preview rejected"), rejectedFrame);
    assert.ok(rejectedFrame.includes("Appearance: solarized"), rejectedFrame);
    assert.ok(rejectedFrame.includes("Source: saved here"), rejectedFrame);

    const recover = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Discard ALL profile changes" }),
    );
    assertAction(recover, "pointer", "profile.discard");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const recoveredFrame = renderer.screen.captureText();
    assert.ok(recoveredFrame.includes("Appearance: solarized"), recoveredFrame);
    assert.ok(!recoveredFrame.includes("Preview rejected"), recoveredFrame);
    assert.equal(catalog.resolve(editorClient, "profile-work").draftError, undefined);
    assert.equal(theme(catalog, editorClient, "profile-work"), "solarized");

    const darkSwitch = renderer.screen.getByRole("switch", { name: "Dark appearance" });
    const bounds = darkSwitch.node?.bounds;
    assert.ok(bounds);
    assert.ok(bounds.width > 0);
    assert.ok(bounds.column + bounds.width <= 40);
    assert.equal(renderer.output.rendered.layout.viewport.columns, 40);
    const geometry = renderer.native.applied.geometry ?? renderer.native.geometry;
    assert.ok(geometry);
    assert.ok(
      geometry.placements.some(
        ({ rect, visible }) => visible && rect.column >= 0 && rect.column + rect.width <= 40,
      ),
    );
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          conflictPhase,
          conflictReached,
          releaseInstalled: releaseDelayedSave !== undefined,
          conflictResult,
          nativeConflictResult:
            nativeConflictResult?.ok === false
              ? nativeConflictResult.error
              : nativeConflictResult?.value,
          nativeConflictError:
            nativeConflictError instanceof Error
              ? nativeConflictError.message
              : String(nativeConflictError),
          workUnsaved: catalog.hasUnsavedChanges(editorClient, "profile-work"),
          workSavedTheme: theme(catalog, "observer", "profile-work"),
          switch: diagnosticControl(
            renderer.screen.queryByRole("switch", { name: "Dark appearance" }),
          ),
          focus: renderer.screen.queryFocused(),
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    releaseDelayedSave?.();
    try {
      await observeConflict("cleanup observes original native Save click after conflict release");
    } finally {
      assert.equal(renderer.dispose().ok, true);
      editor.dispose();
    }
  }

  assert.equal(renderer.snapshot.status, "disposed");
});

void test("create and copy preserve the original profile draft", async (context) => {
  const profiles = new Map<string, ProfileEntry>([
    [
      "appearance-base",
      available("appearance-base", "Shared appearance", "base-1", {
        appearance: { local: { theme: "light" } },
      }),
    ],
    [
      "profile-work",
      available("profile-work", "Work", "work-1", {
        appearance: {
          source: { kind: "follow", profileId: "appearance-base", section: "appearance" },
        },
      }),
    ],
    [
      "profile-personal",
      available("profile-personal", "Personal", "personal-1", {
        appearance: { local: { theme: "light" } },
      }),
    ],
  ]);
  const catalog = new ProfileDraftCatalog({
    profiles,
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const editorClient = "create-copy-editor";
  const concurrentClient = "create-copy-concurrent";
  let identitySequence = 0;
  let delayNextCreate = false;
  let deliverLateCreate: (() => void) | undefined;
  const createEntered = deferred<void>();
  let createReached = false;
  let lateCreateResult: ReturnType<typeof catalog.createProfile> | undefined;
  let createPhase = "before delayed create";
  let nativeCreateResult: Parameters<typeof assertAction>[0] | undefined;
  let nativeCreateError: unknown;
  let pendingCreate:
    | Promise<{ result: Parameters<typeof assertAction>[0] } | { error: unknown }>
    | undefined;
  async function createBarrier<T>(promise: Promise<T>, phase: string): Promise<T> {
    createPhase = phase;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Delayed create barrier timed out: ${phase}`)),
            2000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function observeCreate(phase: string): Promise<void> {
    if (!pendingCreate) return;
    const outcome = await createBarrier(pendingCreate, phase);
    if ("error" in outcome) throw outcome.error;
    assertAction(outcome.result, "pointer", "profile.create");
    pendingCreate = undefined;
  }
  const peer: ProfileEditorPeer = {
    openDraft: (profileId) => {
      catalog.openDraft(editorClient, profileId);
    },
    resolveDraft: (profileId) => catalog.resolve(editorClient, profileId),
    hasUnsavedChanges: (profileId) => catalog.hasUnsavedChanges(editorClient, profileId),
    setAppearanceTheme: (profileId, value) => updateTheme(catalog, editorClient, profileId, value),
    discardDraft: (profileId) => catalog.discardDraft(editorClient, profileId),
    saveDraft: (profileId) => catalog.saveDraft(editorClient, profileId),
    createProfile(displayName) {
      const result = catalog.createProfile(`generated-${++identitySequence}`, displayName);
      if (!delayNextCreate) return result;
      delayNextCreate = false;
      const response = deferred<ReturnType<typeof catalog.createProfile>>();
      deliverLateCreate = () => response.resolve(result);
      lateCreateResult = result;
      createReached = true;
      createEntered.resolve();
      return response.promise;
    },
    saveDraftAsCopy(sourceProfileId, displayName) {
      return catalog.saveDraftAsCopy(
        editorClient,
        sourceProfileId,
        `generated-${++identitySequence}`,
        displayName,
      );
    },
  };
  const editor = createProfileEditor({ id: "profile-work", label: "Work" }, peer, () => {});
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(editor.source, {
      viewport: { columns: 40, rows: 28 },
      actions: {
        "profile.theme.toggle": () => editor.toggleTheme(),
        "profile.discard": () => editor.discard(),
        "profile.save": () => editor.save(),
        "profile.create": () => editor.create(),
        "profile.copy": () => editor.saveAsCopy(),
      },
    });
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure:
          cause instanceof ComponentTestRendererException
            ? { name: cause.name, error: cause.error }
            : {
                name: cause instanceof Error ? cause.name : typeof cause,
                message: cause instanceof Error ? cause.message : null,
              },
        viewport: { columns: 40, rows: 28 },
        frame: null,
        publicBounds: null,
        nativeGeometry: null,
      }),
    );
    editor.dispose();
    throw cause;
  }

  async function enterName(value: string): Promise<void> {
    const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
    const focused = await renderer.user.clickTarget(input);
    if (!focused.ok) throw new Error(focused.error.code);
    renderer.screen.assertFocus(input.nodeId);
    const filled = await renderer.user.fill(value);
    if (!filled.ok) throw new Error(filled.error.code);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
      value,
    );
  }

  // Query selection and preview without depending on where the header or controls are painted.
  function assertSelectedProfile(name: string, id: string, dark: boolean): void {
    assert.equal(renderer.screen.getByRole("textbox", { name: "Profile name" }).node?.value, name);
    renderer.screen.getByText(`ID: ${id}`, { exact: false });
    assert.equal(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }).node?.state.checked,
      dark,
    );
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assertSelectedProfile("Work", "profile-work", false);
    renderer.screen.getByRole("textbox", { name: "New profile name" });

    const darkSwitch = renderer.screen.getByRole("switch", { name: "Dark appearance" });
    const mouseEdit = await renderer.user.clickTarget(darkSwitch);
    assertAction(mouseEdit, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    assert.equal(theme(catalog, "observer", "profile-work"), "light");

    assertThemeFocus(context, renderer);
    const keyboardEdit = await renderer.user.keyboard({ key: "Enter" });
    assertAction(keyboardEdit, "keyboard", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, "profile-work"), "light");
    const secondKeyboardEdit = await renderer.user.keyboard({ key: "Enter" });
    assertAction(secondKeyboardEdit, "keyboard", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");

    await enterName("Fresh");
    const create = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Create profile" }),
    );
    assertAction(create, "pointer", "profile.create");
    await renderer.screen.waitForText(/Profile created/u);
    await editor.source.whenIdle();
    assertSelectedProfile("Fresh", "generated-1", false);
    renderer.screen.getByText("Appearance: light", { exact: false });
    assert.equal(theme(catalog, "observer", "profile-work"), "light");
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");

    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    await renderer.user.idle();
    await editor.source.whenIdle();
    assertSelectedProfile("Work", "profile-work", true);
    await enterName("Working copy");
    const copy = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save as copy" }),
    );
    assertAction(copy, "pointer", "profile.copy");
    await renderer.screen.waitForText(/Saved as copy/u);
    await editor.source.whenIdle();
    assertSelectedProfile("Working copy", "generated-2", true);
    assert.equal(theme(catalog, "observer", "profile-work"), "light");
    assert.equal(theme(catalog, "observer", "generated-2"), "dark");
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");

    catalog.openDraft(concurrentClient, "profile-work");
    updateTheme(catalog, concurrentClient, "profile-work", "solarized");
    assert.equal(catalog.saveDraft(concurrentClient, "profile-work").status, "saved");
    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    await editor.source.whenIdle();
    await enterName("Conflicted copy");
    const conflict = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save as copy" }),
    );
    assertAction(conflict, "pointer", "profile.copy");
    await renderer.screen.waitForText(/Copy conflict/u);
    await editor.source.whenIdle();
    assertSelectedProfile("Work", "profile-work", true);
    renderer.screen.getByText("Copy conflict", { exact: false });
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    assert.equal(theme(catalog, "observer", "profile-work"), "solarized");

    await enterName("");
    const invalid = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save as copy" }),
    );
    assertAction(invalid, "pointer", "profile.copy");
    await renderer.screen.waitForText(/Copy invalid/u);
    await editor.source.whenIdle();
    assertSelectedProfile("Work", "profile-work", true);
    renderer.screen.getByText("Copy invalid", { exact: false });
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");

    delayNextCreate = true;
    await enterName("Late profile");
    const originalDraftBeforeLateCreate = catalog.getDraft(editorClient, "profile-work");
    assert.ok(originalDraftBeforeLateCreate);
    const lateCreate = renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Create profile" }),
    );
    pendingCreate = lateCreate.then(
      (result) => {
        nativeCreateResult = result;
        return { result };
      },
      (error: unknown) => {
        nativeCreateError = error;
        return { error };
      },
    );
    await createBarrier(
      Promise.race([
        createEntered.promise,
        pendingCreate.then((outcome) => {
          if (createReached) return;
          if ("error" in outcome) throw outcome.error;
          assertAction(outcome.result, "pointer", "profile.create");
          throw new Error("Native create completed before delayed peer entry");
        }),
      ]),
      "peer created profile and installed withheld response",
    );
    assert.ok(deliverLateCreate);
    assert.equal(lateCreateResult?.status, "created");
    if (lateCreateResult?.status !== "created")
      throw new Error("Delayed create did not create a profile");
    assert.equal(lateCreateResult.profile.displayName, "Late profile");
    assert.equal(
      catalog.getEditorState("observer", lateCreateResult.profile.id)?.savedRevision,
      lateCreateResult.profile.revision,
    );
    assert.equal(theme(catalog, "observer", lateCreateResult.profile.id), "light");
    assert.equal(catalog.getDraft(editorClient, "profile-work"), originalDraftBeforeLateCreate);
    editor.updateSelectedProfile({ id: "profile-personal", label: "Personal" });
    deliverLateCreate();
    await observeCreate("original native Create click consumed late reply after profile switch");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assertSelectedProfile("Personal", "profile-personal", false);
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    assert.equal(catalog.getDraft(editorClient, "profile-work"), originalDraftBeforeLateCreate);

    const workDraft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(workDraft);
    catalog.updateDraft(editorClient, "profile-work", {
      ...workDraft.sections,
      appearance: {
        ...workDraft.sections.appearance,
        source: { kind: "follow", profileId: "profile-work", section: "appearance" },
      },
    });
    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Preview rejected"));
    const discard = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Discard ALL profile changes" }),
    );
    assertAction(discard, "pointer", "profile.discard");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assertSelectedProfile("Work", "profile-work", false);
    renderer.screen.getByText("Appearance: solarized", { exact: false });
    assert.ok(!renderer.screen.captureText().includes("Preview rejected"));
    assert.equal(theme(catalog, editorClient, "profile-work"), "solarized");

    const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
    assert.ok(input.node?.bounds);
    assert.ok(input.node.bounds.width > 0);
    assert.ok(input.node.bounds.column + input.node.bounds.width <= 40);
    assert.equal(renderer.output.rendered.layout.viewport.columns, 40);
    const geometry = renderer.native.applied.geometry ?? renderer.native.geometry;
    assert.ok(geometry);
    assert.ok(
      geometry.placements.some(
        ({ rect, visible }) => visible && rect.column >= 0 && rect.column + rect.width <= 40,
      ),
    );
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          createPhase,
          createReached,
          releaseInstalled: deliverLateCreate !== undefined,
          lateCreateResult,
          nativeCreateResult:
            nativeCreateResult?.ok === false ? nativeCreateResult.error : nativeCreateResult?.value,
          nativeCreateError:
            nativeCreateError instanceof Error
              ? nativeCreateError.message
              : String(nativeCreateError),
          input: diagnosticControl(
            renderer.screen.queryByRole("textbox", { name: "New profile name" }),
          ),
          focus: renderer.screen.queryFocused(),
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    deliverLateCreate?.();
    try {
      await observeCreate("cleanup observes original native Create click after response release");
    } finally {
      assert.equal(renderer.dispose().ok, true);
      editor.dispose();
    }
  }

  assert.equal(renderer.snapshot.status, "disposed");
});

void test("unsaved profile close preserves drafts and rejects stale completion", async (context) => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "theme-base",
        available("theme-base", "Shared appearance", "theme-1", {
          appearance: { local: { theme: "light" } },
        }),
      ],
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: {
            source: { kind: "follow", profileId: "theme-base", section: "appearance" },
          },
        }),
      ],
      [
        "profile-personal",
        available("profile-personal", "Personal", "personal-1", {
          appearance: { local: { theme: "light" } },
        }),
      ],
    ]),
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const editorClient = "close-editor-client";
  const concurrentClient = "close-concurrent-client";
  let closeCount = 0;
  const onClose = (): void => {
    closeCount++;
  };
  let delayNextSave = false;
  let rejectNextSave = false;
  let invalidateNextSave = false;
  let failNextDiscard = false;
  let releaseDelayedSave: (() => void) | undefined;
  const delayedSaveEntered = deferred<void>();
  let delayedSaveReached = false;
  let saveBoundary = "before delayed save";
  let pendingSaveResult: Parameters<typeof assertAction>[0] | undefined;
  let pendingSaveError: unknown;
  let pendingSaveOutcome:
    | Promise<{ result: Parameters<typeof assertAction>[0] } | { error: unknown }>
    | undefined;
  async function saveBarrier<T>(promise: Promise<T>, phase: string): Promise<T> {
    saveBoundary = phase;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Delayed save barrier timed out: ${phase}`)),
            2000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function observePendingSave(phase: string): Promise<void> {
    if (!pendingSaveOutcome) return;
    const outcome = await saveBarrier(pendingSaveOutcome, phase);
    if ("error" in outcome) throw outcome.error;
    verifyAction(outcome.result, "pointer", "profile.close.save");
    pendingSaveOutcome = undefined;
  }
  const peer: ProfileEditorPeer = {
    openDraft: (profileId) => {
      catalog.openDraft(editorClient, profileId);
    },
    resolveDraft: (profileId) => catalog.resolve(editorClient, profileId),
    hasUnsavedChanges: (profileId) => catalog.hasUnsavedChanges(editorClient, profileId),
    setAppearanceTheme: (profileId, value) => updateTheme(catalog, editorClient, profileId, value),
    discardDraft(profileId) {
      if (failNextDiscard) {
        failNextDiscard = false;
        return false;
      }
      return catalog.discardDraft(editorClient, profileId);
    },
    saveDraft(profileId) {
      if (rejectNextSave) {
        rejectNextSave = false;
        return Promise.reject(new Error("save transport failed"));
      }
      if (invalidateNextSave) {
        invalidateNextSave = false;
        return { status: "invalid", error: "draft rejected" };
      }
      const result = catalog.saveDraft(editorClient, profileId);
      if (!delayNextSave) return result;
      delayNextSave = false;
      const response = deferred<ProfileDraftSaveResult>();
      releaseDelayedSave = () => {
        response.resolve(result);
      };
      delayedSaveReached = true;
      delayedSaveEntered.resolve();
      return response.promise;
    },
    createProfile: (displayName) => catalog.createProfile("profile-created", displayName),
    saveDraftAsCopy: (sourceProfileId, displayName) =>
      catalog.saveDraftAsCopy(editorClient, sourceProfileId, "profile-copy", displayName),
  };

  let disposeEditor: (() => void) | undefined;
  let activeRenderer: { current: ReturnType<typeof testRender> } | undefined;
  let creationFailure: unknown;
  let actionError: unknown;
  let publicBounds: unknown;
  function mount(
    nextEditor: ReturnType<typeof createProfileEditor>,
  ): ReturnType<typeof testRender> {
    creationFailure = undefined;
    try {
      return testRender(nextEditor.source, {
        viewport: { columns: 40, rows: 28 },
        actions: {
          "profile.close.request": () => nextEditor.requestClose(),
          "profile.close.save": () => nextEditor.saveAndClose(),
          "profile.close.discard": () => nextEditor.discardAndClose(),
          "profile.close.cancel": () => nextEditor.cancelClose(),
          "profile.close.dismiss": () => nextEditor.cancelClose(),
          "profile.theme.toggle": () => nextEditor.toggleTheme(),
        },
      });
    } catch (cause) {
      creationFailure =
        cause instanceof ComponentTestRendererException
          ? { name: cause.name, error: cause.error }
          : {
              name: cause instanceof Error ? cause.name : typeof cause,
              message: cause instanceof Error ? cause.message : null,
            };
      throw cause;
    }
  }
  function verifyAction(
    result: Parameters<typeof assertAction>[0],
    route: "keyboard" | "pointer",
    commandId: string,
  ): void {
    actionError = result.ok
      ? { route: result.value.route, commandId: result.value.command?.commandId }
      : { code: result.error.code, message: result.error.cause?.message ?? null };
    assertAction(result, route, commandId);
    actionError = null;
  }

  try {
    const cleanEditor = createProfileEditor({ id: "profile-work", label: "Work" }, peer, onClose);
    disposeEditor = () => cleanEditor.dispose();
    const cleanRenderer = mount(cleanEditor);
    activeRenderer = { current: cleanRenderer };
    assert.equal(cleanRenderer.native.acknowledgement.accepted, true);
    assert.equal(cleanRenderer.native.applied.columns, 40);
    const cleanClose = await cleanRenderer.user.clickTarget(
      cleanRenderer.screen.getByRole("button", { name: "Close editor" }),
    );
    verifyAction(cleanClose, "pointer", "profile.close.request");
    await cleanRenderer.user.idle();
    await cleanEditor.source.whenIdle();
    assert.equal(closeCount, 1);
    assert.ok(!cleanRenderer.screen.captureText().includes("Save changes before closing?"));
    assert.ok(catalog.getDraft(editorClient, "profile-work"));
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(cleanRenderer.dispose().ok, true);
    assert.equal(cleanRenderer.snapshot.status, "disposed");
    activeRenderer = undefined;
    cleanEditor.dispose();
    disposeEditor = undefined;

    catalog.openDraft(concurrentClient, "profile-work");
    const workingDraft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(workingDraft);
    catalog.updateDraft(editorClient, "profile-work", {
      ...workingDraft.sections,
      appearance: {
        ...workingDraft.sections.appearance,
        local: { theme: "light" },
      },
    });
    assert.equal(theme(catalog, editorClient, "profile-work"), "light");
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    const editor = createProfileEditor({ id: "profile-work", label: "Work" }, peer, onClose);
    disposeEditor = () => editor.dispose();
    const renderer = mount(editor);
    activeRenderer = { current: renderer };
    const changed = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    verifyAction(changed, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    updateTheme(catalog, concurrentClient, "profile-work", "solarized");
    assert.equal(catalog.saveDraft(concurrentClient, "profile-work").status, "saved");

    const close = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close editor" }),
    );
    verifyAction(close, "pointer", "profile.close.request");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const promptFrame = renderer.screen.captureText();
    assert.ok(promptFrame.includes("Save changes before closing?"), promptFrame);
    assert.ok(promptFrame.includes("Save ALL profile changes and close"), promptFrame);
    assert.ok(promptFrame.includes("Discard ALL profile changes and close"), promptFrame);
    assert.ok(promptFrame.includes("Cancel"), promptFrame);
    const cancel = renderer.screen.getByRole("button", { name: "Cancel" });
    const cancelBounds = cancel.node?.bounds;
    assert.ok(cancelBounds, "Cancel must expose visible native bounds");
    assert.ok(cancelBounds.width > 0 && cancelBounds.height > 0);
    assert.ok(cancelBounds.column >= 0 && cancelBounds.row >= 0);
    assert.ok(cancelBounds.column + cancelBounds.width <= 40);
    assert.ok(cancelBounds.row + cancelBounds.height <= 28);
    assert.notEqual(cancel.node?.state?.disabled, true);
    assert.equal(cancel.node?.state?.selected, true);
    const dialog = renderer.screen.getByRole("dialog", { name: "Unsaved profile changes" });
    assert.ok(dialog.node?.bounds);
    assert.ok(dialog.node.bounds.width > 0);
    assert.ok(dialog.node.bounds.column + dialog.node.bounds.width <= 40);
    publicBounds = { dialog: dialog.node.bounds };
    assert.equal(renderer.output.rendered.layout.viewport.columns, 40);
    const dialogGeometry = renderer.native.applied.geometry ?? renderer.native.geometry;
    assert.ok(dialogGeometry);
    assert.ok(
      dialogGeometry.placements.some(
        ({ rect, visible }) => visible && rect.column >= 0 && rect.column + rect.width <= 40,
      ),
    );

    const escapeCancel = await renderer.user.keyboard({ key: "Escape" });
    verifyAction(escapeCancel, "keyboard", "profile.close.dismiss");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Close canceled · draft kept"));
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    const reopenByKeyboard = await renderer.user.keyboard({ key: "Enter" });
    verifyAction(reopenByKeyboard, "keyboard", "profile.close.request");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Save changes before closing?"));

    const conflictSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes and close" }),
    );
    verifyAction(conflictSave, "pointer", "profile.close.save");
    await renderer.screen.waitForText(/Save conflict · draft kept/u);
    await editor.source.whenIdle();
    const conflictFrame = renderer.screen.captureText();
    assert.ok(conflictFrame.includes("Save changes before closing?"), conflictFrame);
    assert.ok(conflictFrame.includes("Save conflict · draft kept"), conflictFrame);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    rejectNextSave = true;
    const failedSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes and close" }),
    );
    verifyAction(failedSave, "pointer", "profile.close.save");
    await renderer.screen.waitForText(/Save failed · draft kept/u);
    await editor.source.whenIdle();
    const failedFrame = renderer.screen.captureText();
    assert.ok(failedFrame.includes("Save changes before closing?"), failedFrame);
    assert.ok(failedFrame.includes("Save failed · draft kept"), failedFrame);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    invalidateNextSave = true;
    const invalidSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes and close" }),
    );
    verifyAction(invalidSave, "pointer", "profile.close.save");
    await renderer.screen.waitForText(/Draft invalid · saved value kept/u);
    await editor.source.whenIdle();
    const invalidFrame = renderer.screen.captureText();
    assert.ok(invalidFrame.includes("Save changes before closing?"), invalidFrame);
    assert.ok(invalidFrame.includes("Draft invalid · saved value kept"), invalidFrame);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    const cancelButton = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Cancel" }),
    );
    verifyAction(cancelButton, "pointer", "profile.close.cancel");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Profile: Work"));

    editor.updateSelectedProfile({ id: "profile-personal", label: "Personal" });
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Profile: Personal"));
    const personalEdit = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    verifyAction(personalEdit, "pointer", "profile.theme.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-personal"), true);

    const personalClose = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close editor" }),
    );
    verifyAction(personalClose, "pointer", "profile.close.request");
    await renderer.user.idle();
    await editor.source.whenIdle();
    delayNextSave = true;
    const savePersonal = renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes and close" }),
    );
    pendingSaveOutcome = savePersonal.then(
      (result) => {
        pendingSaveResult = result;
        return { result };
      },
      (error: unknown) => {
        pendingSaveError = error;
        return { error };
      },
    );
    await saveBarrier(
      Promise.race([
        delayedSaveEntered.promise,
        pendingSaveOutcome.then((outcome) => {
          if (delayedSaveReached) return;
          if ("error" in outcome) throw outcome.error;
          verifyAction(outcome.result, "pointer", "profile.close.save");
          throw new Error("Native save completed before delayed peer entry");
        }),
      ]),
      "peer persisted Personal and installed delayed response",
    );
    assert.ok(releaseDelayedSave);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-personal"), false);
    assert.equal(theme(catalog, "observer", "profile-personal"), "dark");
    assert.equal(closeCount, 1);

    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    releaseDelayedSave();
    await observePendingSave("original native Save click consumed released reply");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const staleFrame = renderer.screen.captureText();
    assert.ok(staleFrame.includes("Profile: Work"), staleFrame);
    assert.ok(staleFrame.includes("Appearance: dark"), staleFrame);
    assert.equal(closeCount, 1);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);

    const workClose = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close editor" }),
    );
    verifyAction(workClose, "pointer", "profile.close.request");
    await renderer.user.idle();
    await editor.source.whenIdle();
    failNextDiscard = true;
    const discardClose = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Discard ALL profile changes and close" }),
    );
    verifyAction(discardClose, "pointer", "profile.close.discard");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Discard failed · draft kept"));
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), true);
    const successfulDiscard = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Discard ALL profile changes and close" }),
    );
    verifyAction(successfulDiscard, "pointer", "profile.close.discard");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(closeCount, 2);
    assert.equal(catalog.getDraft(editorClient, "profile-work"), undefined);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(theme(catalog, "observer", "profile-work"), "solarized");

    assert.equal(renderer.dispose().ok, true);
    assert.equal(renderer.snapshot.status, "disposed");
    activeRenderer = undefined;
    editor.dispose();
    disposeEditor = undefined;

    const saveEditor = createProfileEditor(
      { id: "profile-personal", label: "Personal" },
      peer,
      onClose,
    );
    disposeEditor = () => saveEditor.dispose();
    const saveRenderer = mount(saveEditor);
    activeRenderer = { current: saveRenderer };
    const personalTheme = await saveRenderer.user.clickTarget(
      saveRenderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    verifyAction(personalTheme, "pointer", "profile.theme.toggle");
    await saveRenderer.user.idle();
    await saveEditor.source.whenIdle();
    assert.equal(theme(catalog, editorClient, "profile-personal"), "light");
    const saveClose = await saveRenderer.user.clickTarget(
      saveRenderer.screen.getByRole("button", { name: "Close editor" }),
    );
    verifyAction(saveClose, "pointer", "profile.close.request");
    await saveRenderer.user.idle();
    await saveEditor.source.whenIdle();
    const saveAndClose = await saveRenderer.user.clickTarget(
      saveRenderer.screen.getByRole("button", { name: "Save ALL profile changes and close" }),
    );
    verifyAction(saveAndClose, "pointer", "profile.close.save");
    await saveRenderer.user.idle();
    await saveEditor.source.whenIdle();
    assert.equal(closeCount, 3);
    assert.equal(catalog.getDraft(editorClient, "profile-personal"), undefined);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-personal"), false);
    assert.equal(theme(catalog, "observer", "profile-personal"), "light");
  } catch (cause) {
    const failure = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    if (creationFailure !== undefined) {
      boundedNativeDiagnostic(
        context,
        JSON.stringify({
          failure: creationFailure,
          viewport: { columns: 40, rows: 28 },
          frame: null,
          publicBounds: null,
          nativeGeometry: null,
        }),
      );
    } else if (activeRenderer) {
      const renderer = activeRenderer.current;
      boundedNativeDiagnostic(
        context,
        JSON.stringify(
          {
            failure,
            actionError,
            saveBoundary,
            delayedSaveReached,
            delayedReleaseInstalled: releaseDelayedSave !== undefined,
            pendingSaveResult:
              pendingSaveResult?.ok === false ? pendingSaveResult.error : pendingSaveResult?.value,
            pendingSaveError:
              pendingSaveError instanceof Error
                ? pendingSaveError.message
                : String(pendingSaveError),
            closeCount,
            personalUnsaved: catalog.hasUnsavedChanges(editorClient, "profile-personal"),
            personalSavedTheme: theme(catalog, "observer", "profile-personal"),
            viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
            frame: renderer.screen.captureText(),
            publicBounds,
            focus: renderer.screen.queryFocused(),
          },
          (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
          2,
        ),
      );
    } else {
      boundedNativeDiagnostic(
        context,
        JSON.stringify({
          failure,
          actionError,
          viewport: { columns: 40, rows: 28 },
          frame: null,
          publicBounds,
          nativeGeometry: null,
        }),
      );
    }
    throw cause;
  } finally {
    releaseDelayedSave?.();
    try {
      await observePendingSave("cleanup observes retained native Save click after gate release");
    } finally {
      if (activeRenderer) {
        assert.equal(activeRenderer.current.dispose().ok, true);
        assert.equal(activeRenderer.current.snapshot.status, "disposed");
      }
      disposeEditor?.();
    }
  }
});

void test("catalog peer publishes native profile edits without crossing clients", async (context) => {
  const profileId = "profile-source";
  const profileName = "Same display name";
  const editorClient = "editor-client";
  const otherClient = "other-client";
  const observerClient = "saved-observer";
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        profileId,
        available(profileId, profileName, "source-1", {
          appearance: { local: { theme: "light" } },
          pluginConfiguration: { local: { example: { mode: "saved" } } },
        }),
      ],
    ]),
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const peer = createProfileEditorPeer(catalog, editorClient);
  const otherPeer = createProfileEditorPeer(catalog, otherClient);
  otherPeer.openDraft(profileId);
  updateTheme(catalog, otherClient, profileId, "solarized");
  const otherDraft = catalog.getDraft(otherClient, profileId);
  assert.ok(otherDraft);
  const editorDraft = catalog.openDraft(editorClient, profileId);
  catalog.updateDraft(editorClient, profileId, {
    ...editorDraft.sections,
    pluginConfiguration: {
      ...editorDraft.sections.pluginConfiguration,
      local: {
        ...editorDraft.sections.pluginConfiguration?.local,
        example: { mode: "temporary" },
      },
    },
  });

  function assertPluginMode(clientId: string, targetProfileId: string, expected: string): void {
    const value = catalog.resolve(clientId, targetProfileId).sections.pluginConfiguration.values[
      "example"
    ];
    assert.ok(value && typeof value === "object" && !Array.isArray(value));
    assert.equal(Reflect.get(value, "mode"), expected);
  }

  const editor = createProfileEditor({ id: profileId, label: profileName }, peer, () => {});
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(editor.source, {
      viewport: { columns: 80, rows: 28 },
      actions: {
        "profile.editor.open": (input?: UIActionContext) =>
          editor.actions["profile.editor.open"]?.(input),
        "profile.theme.toggle": () => editor.toggleTheme(),
        "profile.save": () => editor.save(),
        "profile.create": () => editor.create(),
        "profile.copy": () => editor.saveAsCopy(),
      },
    });
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure:
          cause instanceof ComponentTestRendererException
            ? { name: cause.name, error: cause.error }
            : {
                name: cause instanceof Error ? cause.name : typeof cause,
                message: cause instanceof Error ? cause.message : null,
              },
        viewport: { columns: 80, rows: 28 },
        frame: null,
        publicBounds: null,
        idleFailure: null,
        nativeGeometry: null,
      }),
    );
    editor.dispose();
    throw cause;
  }

  let currentAction = "initial native render";
  let actionError: unknown = null;
  let idleFailure: string | null = null;
  let publicBounds: unknown = null;
  async function settle(): Promise<void> {
    try {
      await renderer.user.idle();
      await editor.source.whenIdle();
    } catch (cause) {
      idleFailure = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
      throw cause;
    }
  }
  function verifyAction(
    result: Parameters<typeof assertAction>[0],
    route: "keyboard" | "pointer",
    commandId: string,
  ): void {
    actionError = result.ok
      ? { route: result.value.route, commandId: result.value.command?.commandId }
      : { code: result.error.code, message: result.error.cause?.message ?? null };
    assertAction(result, route, commandId);
    actionError = null;
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 80);
    assert.ok(renderer.screen.captureText().includes(`Profile: ${profileName}`));
    assert.equal(theme(catalog, observerClient, profileId), "light");
    assertPluginMode(editorClient, profileId, "temporary");

    currentAction = "pointer theme preview";
    const observeInitialTheme = (
      phase: string,
      result?: Parameters<typeof assertAction>[0],
    ): void =>
      boundedNativeDiagnostic(
        context,
        JSON.stringify(
          {
            phase,
            viewport: { columns: 80, rows: 28 },
            control: diagnosticControl(
              renderer.screen.queryByRole("switch", { name: "Dark appearance" }),
            ),
            guardState: peer.getProfileEditorState?.(profileId) ?? null,
            preview: editor.appearancePreview() ?? null,
            publishedOrigins: editor
              .getActionOrigins()
              .filter(({ commandId }) => commandId === "profile.theme.toggle")
              .slice(0, 4),
            readiness:
              "No public saving/ready flag; guard, preview, control and origins are separate observations",
            focus: renderer.screen.queryFocused(),
            receipt:
              result?.ok === true
                ? {
                    route: result.value.route,
                    command: result.value.command,
                    handled: result.value.handled,
                  }
                : result?.ok === false
                  ? result.error
                  : null,
          },
          (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        ),
      );
    observeInitialTheme("before first catalog theme pointer");
    await readyEditor(editor);
    await settle();
    const readyThemeSwitch = renderer.screen.getByRole("switch", { name: "Dark appearance" });
    assert.equal(readyThemeSwitch.node?.state.disabled, false);
    assert.ok((readyThemeSwitch.node?.bounds?.width ?? 0) > 0);
    assert.ok((readyThemeSwitch.node?.bounds?.height ?? 0) > 0);
    assert.ok(
      editor
        .getActionOrigins()
        .some(
          ({ commandId, nodeId }) =>
            commandId === "profile.theme.toggle" && nodeId === readyThemeSwitch.nodeId,
        ),
    );
    observeInitialTheme("ready and committed before first catalog pointer");
    publicBounds = renderer.screen.getByRole("switch", { name: "Dark appearance" }).node?.bounds;
    const pointerEdit = await renderer.user.clickTarget(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }),
    );
    observeInitialTheme(
      "after first catalog pointer receipt before verification/idle",
      pointerEdit,
    );
    verifyAction(pointerEdit, "pointer", "profile.theme.toggle");
    await settle();
    observeInitialTheme("after existing catalog idle before effect assertions");
    assert.equal(theme(catalog, editorClient, profileId), "dark");
    assert.equal(theme(catalog, observerClient, profileId), "light");
    assert.equal(theme(catalog, otherClient, profileId), "solarized");
    assert.equal(catalog.getDraft(otherClient, profileId), otherDraft);
    assertPluginMode(editorClient, profileId, "temporary");

    currentAction = "keyboard theme preview";
    const keyboardEdit = await renderer.user.keyboard({ key: "Enter" });
    verifyAction(keyboardEdit, "keyboard", "profile.theme.toggle");
    await settle();
    assert.equal(theme(catalog, editorClient, profileId), "light");
    const finalPreview = await renderer.user.keyboard({ key: "Enter" });
    verifyAction(finalPreview, "keyboard", "profile.theme.toggle");
    await settle();
    assert.equal(theme(catalog, editorClient, profileId), "dark");
    assert.equal(theme(catalog, observerClient, profileId), "light");
    assertPluginMode(editorClient, profileId, "temporary");

    currentAction = "save editor client draft";
    const guardBeforeSave = peer.getProfileEditorState?.(profileId)?.guard;
    assert.ok(guardBeforeSave);
    publicBounds = renderer.screen.getByRole("button", { name: "Save ALL profile changes" }).node
      ?.bounds;
    const save = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    verifyAction(save, "pointer", "profile.save");
    await settle();
    assert.equal(catalog.getDraft(editorClient, profileId), undefined);
    assert.equal(peer.getProfileEditorState?.(profileId)?.guard, null);
    assert.equal(catalog.hasUnsavedChanges(editorClient, profileId), false);
    assert.ok(renderer.screen.captureText().includes("Appearance: dark"));
    assert.equal(theme(catalog, observerClient, profileId), "dark");
    assert.equal(theme(catalog, otherClient, profileId), "solarized");
    assert.equal(catalog.hasUnsavedChanges(otherClient, profileId), true);
    assert.equal(catalog.getDraft(otherClient, profileId), otherDraft);
    assertPluginMode(observerClient, profileId, "temporary");
    assertPluginMode(otherClient, profileId, "saved");

    async function enterName(value: string): Promise<void> {
      currentAction = `enter ${value}`;
      const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
      publicBounds = input.node?.bounds;
      const focused = await renderer.user.clickTarget(input);
      if (!focused.ok) throw new Error(focused.error.code);
      const filled = await renderer.user.fill(value);
      if (!filled.ok) throw new Error(filled.error.code);
      await settle();
    }

    const explicitEntry = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Open profile editor" }),
    );
    verifyAction(explicitEntry, "pointer", "profile.editor.open");
    await settle();
    assert.ok(catalog.getDraft(editorClient, profileId));
    const reenteredGuard = peer.getProfileEditorState?.(profileId)?.guard;
    assert.ok(reenteredGuard);
    assert.notEqual(reenteredGuard.lifetime, guardBeforeSave.lifetime);
    await enterName(profileName);
    currentAction = "create profile with an existing display name";
    publicBounds = renderer.screen.getByRole("button", { name: "Create profile" }).node?.bounds;
    const create = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Create profile" }),
    );
    verifyAction(create, "pointer", "profile.create");
    await settle();
    const createdFrame = renderer.screen.captureText();
    assert.ok(createdFrame.includes(`Profile: ${profileName}`), createdFrame);
    assert.ok(createdFrame.includes("Appearance: light"), createdFrame);
    const createdId = /ID: (\S+)/u.exec(createdFrame)?.[1];
    assert.ok(createdId, createdFrame);
    assert.notEqual(createdId, profileId);
    assert.notEqual(createdId, profileName);
    assert.equal(theme(catalog, observerClient, profileId), "dark");
    assert.equal(theme(catalog, otherClient, profileId), "solarized");
    assert.equal(catalog.getDraft(otherClient, profileId), otherDraft);
    assert.equal(theme(catalog, observerClient, createdId), "light");

    editor.updateSelectedProfile({ id: profileId, label: profileName });
    await settle();
    await enterName(profileName);
    currentAction = "copy source using the same display name";
    publicBounds = renderer.screen.getByRole("button", { name: "Save as copy" }).node?.bounds;
    const copy = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save as copy" }),
    );
    verifyAction(copy, "pointer", "profile.copy");
    await settle();
    const copyFrame = renderer.screen.captureText();
    assert.ok(copyFrame.includes(`Profile: ${profileName}`), copyFrame);
    assert.ok(copyFrame.includes("Appearance: dark"), copyFrame);
    const copyId = /ID: (\S+)/u.exec(copyFrame)?.[1];
    assert.ok(copyId, copyFrame);
    assert.notEqual(copyId, profileId);
    assert.notEqual(copyId, createdId);
    assert.notEqual(copyId, profileName);
    assert.equal(theme(catalog, observerClient, profileId), "dark");
    assert.equal(theme(catalog, otherClient, profileId), "solarized");
    assert.equal(catalog.hasUnsavedChanges(otherClient, profileId), true);
    assert.equal(catalog.getDraft(otherClient, profileId), otherDraft);
    assert.equal(theme(catalog, observerClient, copyId), "dark");
    assertPluginMode(observerClient, profileId, "temporary");
    assertPluginMode(observerClient, copyId, "temporary");
    assertPluginMode(otherClient, profileId, "saved");
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          action: currentAction,
          actionError,
          idleFailure,
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          publicBounds,
          focus: renderer.screen.queryFocused(),
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    assert.equal(renderer.snapshot.status, "disposed");
    editor.dispose();
  }
});

void test("profile deletion keeps admitted settings and future defaults", async (context) => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: { local: { theme: "dark" } },
        }),
      ],
      [
        "profile-personal",
        available("profile-personal", "Personal", "personal-1", {
          appearance: { local: { theme: "light" } },
        }),
      ],
      [
        "profile-next",
        available("profile-next", "Next", "next-1", {
          appearance: { local: { theme: "light" } },
        }),
      ],
    ]),
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const admitted = catalog.admit("admitted-run", "profile-work");
  assert.equal(admitted.status, "admitted");
  if (admitted.status !== "admitted") throw new Error("profile was not admitted");
  const admittedSnapshot = admitted.snapshot;
  assert.equal(admittedSnapshot.profile.sections.appearance.values["theme"], "dark");

  const boundPeer = createProfileEditorPeer(catalog, "profile-delete-editor");
  const deleteCalls = new Map<string, number>();
  let delayNextDelete = false;
  let releaseDelete: (() => void) | undefined;
  const deleteEntered = deferred<void>();
  const peer: ProfileEditorPeer = {
    ...boundPeer,
    deleteProfile(profileId) {
      deleteCalls.set(profileId, (deleteCalls.get(profileId) ?? 0) + 1);
      const result = boundPeer.deleteProfile?.(profileId);
      if (!delayNextDelete) return result;
      delayNextDelete = false;
      const acknowledgment = deferred<void>();
      releaseDelete = () => acknowledgment.resolve(undefined);
      deleteEntered.resolve();
      return acknowledgment.promise;
    },
  };
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "delete-runtime",
        historyId: "delete-history",
        sessionId: "delete-session",
      },
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot was rejected");

  const raceEditor = createProfileEditor(
    { id: "profile-personal", label: "Personal" },
    peer,
    () => {},
  );
  let raceRenderer: ReturnType<typeof testRender>;
  try {
    raceRenderer = testRender(raceEditor.source, {
      viewport: { columns: 40, rows: 28 },
      actions: {
        "profile.delete.request": () => raceEditor.requestDelete(),
        "profile.delete.confirm": () => raceEditor.confirmDelete(),
        "profile.delete.cancel": () => raceEditor.cancelDelete(),
        "profile.create": () => raceEditor.create(),
        "profile.close.request": () => raceEditor.requestClose(),
      },
    });
  } catch (cause) {
    raceEditor.dispose();
    throw cause;
  }
  let deletionPhase = "initial Personal readiness";
  let requestedProfileId = "profile-personal";
  try {
    assert.equal(raceRenderer.native.acknowledgement.accepted, true);
    await deleteBarrier(readyEditor(raceEditor), "initial Personal editor preview ready");
    await raceRenderer.user.idle();
    const request = await raceRenderer.user.clickTarget(
      raceRenderer.screen.getByRole("button", { name: "Delete profile" }),
    );
    assertAction(request, "pointer", "profile.delete.request");
    await raceRenderer.user.idle();
    delayNextDelete = true;
    const confirm = await raceRenderer.user.clickTarget(
      raceRenderer.screen.getByRole("button", { name: "Confirm delete" }),
    );
    assertAction(confirm, "pointer", "profile.delete.confirm");
    await deleteBarrier(deleteEntered.promise, "peer entered and installed release hook");
    await raceRenderer.user.idle();
    assert.ok(raceRenderer.screen.captureText().includes("Deleting profile"));
    assert.equal(deleteCalls.get("profile-personal"), 1);
    assert.ok(releaseDelete);

    deletionPhase = "actual Next owner replacement and guarded preview completion";
    requestedProfileId = "profile-next";
    raceEditor.updateSelectedProfile({ id: "profile-next", label: "Next" });
    await deleteBarrier(readyEditor(raceEditor), "Next guarded preview after owner replacement");
    await raceRenderer.user.idle();
    assert.equal(raceEditor.appearancePreview()?.profileId, "profile-next");
    assert.ok(
      raceRenderer.screen.captureText().includes("Profile: Next"),
      raceRenderer.screen.captureText(),
    );
    deletionPhase = "return to pending Personal; native render does not imply delete completion";
    requestedProfileId = "profile-personal";
    raceEditor.updateSelectedProfile({ id: "profile-personal", label: "Personal" });
    await raceRenderer.user.idle();
    const pendingFrame = raceRenderer.screen.captureText();
    assert.ok(pendingFrame.includes("Profile: Personal"), pendingFrame);
    assert.ok(pendingFrame.includes("Deletion in progress"), pendingFrame);
    const deleteControl = raceRenderer.screen.getByRole("button", { name: "Delete profile" });
    assert.equal(deleteControl.node?.state.disabled, true);
    const blockedDelete = await raceRenderer.user.clickTarget(deleteControl);
    assert.ok(blockedDelete.ok);
    assert.equal(blockedDelete.value.pointer?.activated, false);
    raceEditor.requestDelete();
    raceEditor.confirmDelete();
    assert.equal(deleteCalls.get("profile-personal"), 1);

    releaseDelete();
    await deleteBarrier(
      raceRenderer.screen.waitForText("Profile deleted · future defaults", { attempts: 100 }),
      "selected Personal reached terminal deleted state",
    );
    await raceRenderer.user.idle();
    await raceEditor.source.whenIdle();
    const terminalFrame = raceRenderer.screen.captureText();
    assert.ok(terminalFrame.includes("Profile: Personal"), terminalFrame);
    assert.ok(terminalFrame.includes("Profile deleted · future defaults"), terminalFrame);
    assert.equal(deleteCalls.get("profile-personal"), 1);
    assert.equal(theme(catalog, "future-client", "profile-next"), "light");
    const futurePersonal = catalog.resolve("future-client", "profile-personal");
    assert.ok(
      futurePersonal.warnings.some(
        ({ profileId, reason }) => profileId === "profile-personal" && reason === "deleted-source",
      ),
    );
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        phase: deletionPhase,
        requestedProfileId,
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        preview: raceEditor.appearancePreview() ?? null,
        nextGuardState: peer.getProfileEditorState?.("profile-next") ?? null,
        personalGuardState: peer.getProfileEditorState?.("profile-personal") ?? null,
        deleteCalls: Object.fromEntries(deleteCalls),
        viewport: { columns: raceRenderer.frame.columns, rows: raceRenderer.frame.rows },
        frame: raceRenderer.screen.captureText().slice(0, 4096),
        focus: raceRenderer.screen.queryFocused(),
      }),
    );
    throw cause;
  } finally {
    releaseDelete?.();
    assert.equal(raceRenderer.dispose().ok, true);
    raceEditor.dispose();
  }

  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: peer,
    requestResync: (reason) => {
      throw new Error(`unexpected resync request: ${reason}`);
    },
    sendFrame: async () => {},
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 28 },
      actions: workspace.actions,
    });
  } catch (cause) {
    workspace.source.dispose();
    throw cause;
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    const profiles = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Profiles" }),
    );
    assertAction(profiles, "pointer", "workspace.profiles");
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes("Profile: Work"));
    await renderer.screen.waitForText(/Temporary preview/u);

    const requestDelete = async (): Promise<void> => {
      const result = await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Delete profile" }),
      );
      assertAction(result, "pointer", "profile.delete.request");
      await renderer.user.idle();
    };
    await requestDelete();
    const confirmation = renderer.screen.captureText().replace(/\s+/gu, " ");
    assert.ok(confirmation.includes("Delete profile-work?"), confirmation);
    assert.ok(confirmation.includes("Future uses defaults."), confirmation);
    assert.ok(confirmation.includes("Admitted settings stay unchanged."), confirmation);
    const cancel = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Keep profile" }),
    );
    assertAction(cancel, "pointer", "profile.delete.cancel");
    await renderer.user.idle();
    assert.equal(deleteCalls.get("profile-work") ?? 0, 0);
    assert.equal(theme(catalog, "future-client", "profile-work"), "dark");
    assert.deepEqual(catalog.resolve("future-client", "profile-work").warnings, []);

    await requestDelete();
    const confirm = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Confirm delete" }),
    );
    assertAction(confirm, "pointer", "profile.delete.confirm");
    await renderer.screen.waitForText(/Profile deleted/u);
    await renderer.user.idle();
    assert.equal(deleteCalls.get("profile-work"), 1);
    const deletedFrame = renderer.screen.captureText();
    assert.ok(deletedFrame.includes("Profile deleted"), deletedFrame);
    assert.ok(deletedFrame.includes("future defaults"), deletedFrame);
    const future = catalog.resolve("future-client", "profile-work");
    assert.equal(future.sections.appearance.values["theme"], "light");
    assert.ok(
      future.warnings.some(
        ({ profileId, reason }) => profileId === "profile-work" && reason === "deleted-source",
      ),
    );
    assert.equal(admittedSnapshot.profile.sections.appearance.values["theme"], "dark");

    await requiredAction(workspace.actions, "profile.delete.request")();
    assert.equal(deleteCalls.get("profile-work"), 1);
    const profileName = renderer.screen.getByRole("textbox", { name: "New profile name" });
    assert.equal((await renderer.user.clickTarget(profileName)).ok, true);
    assert.equal((await renderer.user.fill("Fresh")).ok, true);
    await renderer.user.idle();
    const create = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Create profile" }),
    );
    assertAction(create, "pointer", "profile.create");
    await renderer.screen.waitForText(/Profile created/u);
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes("Profile: Fresh"));
    const close = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close editor" }),
    );
    assertAction(close, "pointer", "profile.close.request");
    await renderer.user.idle();
    assert.ok(renderer.screen.queryByRole("textbox", { name: "Message input" }));
    const reopen = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Profiles" }),
    );
    assertAction(reopen, "pointer", "workspace.profiles");
    await renderer.user.idle();
    const reopenedFrame = renderer.screen.captureText();
    assert.ok(reopenedFrame.includes("Profile: Work"), reopenedFrame);
    assert.ok(reopenedFrame.includes("Profile deleted"), reopenedFrame);
    await requiredAction(workspace.actions, "profile.delete.request")();
    assert.equal(deleteCalls.get("profile-work"), 1);
    const closeDeleted = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close editor" }),
    );
    assertAction(closeDeleted, "pointer", "profile.close.request");
    await renderer.user.idle();
    await requiredAction(workspace.actions, "profile.delete.confirm")();
    assert.equal(deleteCalls.get("profile-work"), 1);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.source.dispose();
  }
});

void test("profile theme revert preserves inherited sources until save", async (context) => {
  const editorClient = "theme-revert-editor";
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "theme-base",
        available("theme-base", "Shared appearance", "theme-base-1", {
          appearance: { local: { theme: "light", contrast: "normal" } },
        }),
      ],
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: {
            source: { kind: "follow", profileId: "theme-base", section: "appearance" },
            local: { theme: "dark", contrast: "high" },
          },
          pluginConfiguration: {
            local: { "unavailable.plugin": { mode: "opaque", payload: ["preserve", 7] } },
          },
        }),
      ],
    ]),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: {
          theme: { kind: "string", required: true },
          contrast: { kind: "string" },
        },
      },
    },
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "builtin", contrast: "builtin" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const admitted = catalog.admit("admitted-run", "profile-work");
  assert.equal(admitted.status, "admitted");
  if (admitted.status !== "admitted") throw new Error("profile was not admitted");
  const admittedAppearance = admitted.snapshot.profile.sections.appearance;
  assert.equal(admittedAppearance.values["theme"], "dark");

  let revertActionCalls = 0;
  const workspacePeer = createProfileEditorPeer(catalog, editorClient);
  const revertAppearanceTheme = workspacePeer.revertAppearanceTheme?.bind(workspacePeer);
  assert.ok(revertAppearanceTheme);

  const unsupportedClient = "theme-revert-unsupported";
  const unsupportedPeer = createProfileEditorPeer(catalog, unsupportedClient);
  Reflect.deleteProperty(unsupportedPeer, "revertAppearanceTheme");
  const unsupportedEditor = createProfileEditor(
    { id: "profile-work", label: "Work" },
    unsupportedPeer,
    () => {},
  );
  let unsupportedRenderer: ReturnType<typeof testRender>;
  try {
    unsupportedRenderer = testRender(unsupportedEditor.source, {
      viewport: { columns: 40, rows: 28 },
      actions: { "profile.theme.revert": () => unsupportedEditor.revertTheme() },
    });
  } catch (cause) {
    unsupportedEditor.dispose();
    catalog.discardDraft(unsupportedClient, "profile-work");
    throw cause;
  }
  try {
    await readyEditor(unsupportedEditor);
    await unsupportedRenderer.user.idle();
    assert.ok(unsupportedPeer.getProfileEditorState?.("profile-work")?.guard);
    const unsupportedControl = unsupportedRenderer.screen.getByRole("button", {
      name: "Theme revert unsupported",
    });
    const observeUnsupported = (phase: string): void =>
      boundedNativeDiagnostic(
        context,
        JSON.stringify({
          phase,
          guardState: unsupportedPeer.getProfileEditorState?.("profile-work") ?? null,
          preview: unsupportedEditor.appearancePreview() ?? null,
          resolvedTheme: theme(catalog, unsupportedClient, "profile-work"),
          sourceKind: catalog.getAppearanceSourceKind(unsupportedClient, "profile-work") ?? null,
          control: diagnosticControl(
            unsupportedRenderer.screen.queryByRole("button", { name: "Theme revert unsupported" }),
          ),
          publishedOrigins: unsupportedEditor
            .getActionOrigins()
            .filter(({ commandId }) => commandId === "profile.theme.revert")
            .slice(0, 4),
          saving: "Not publicly exposed; no admission inferred from disabled unsupported control",
          frame: unsupportedRenderer.screen.captureText().slice(0, 4096),
        }),
      );
    observeUnsupported("before unsupported revert direct public method (void return)");
    assert.equal(unsupportedControl.node?.state.disabled, true);
    unsupportedEditor.revertTheme();
    observeUnsupported("after unsupported revert before existing idle");
    await unsupportedRenderer.user.idle();
    await unsupportedEditor.source.whenIdle();
    observeUnsupported("after existing unsupported idle before feedback assertion");
    const unsupportedFrame = unsupportedRenderer.screen.captureText();
    if (!unsupportedFrame.includes("This client cannot revert")) {
      boundedNativeDiagnostic(
        context,
        JSON.stringify({
          unsupportedFrame,
          viewport: { columns: 40, rows: 28 },
        }),
      );
    }
    assert.ok(unsupportedFrame.includes("This client cannot revert"), unsupportedFrame);
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "dark");
    assert.equal(catalog.hasUnsavedChanges(unsupportedClient, "profile-work"), false);
  } finally {
    assert.equal(unsupportedRenderer.dispose().ok, true);
    unsupportedEditor.dispose();
    catalog.discardDraft(unsupportedClient, "profile-work");
  }

  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "theme-runtime",
        historyId: "theme-history",
        sessionId: "theme-session",
      },
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot was rejected");
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: {
      ...workspacePeer,
      revertAppearanceTheme: (...args) => {
        revertActionCalls++;
        return revertAppearanceTheme(...args);
      },
    },
    requestResync: (reason) => {
      throw new Error(`unexpected resync request: ${reason}`);
    },
    sendFrame: async () => {},
  });
  // Retain this old host wrapper only for its missing/current-origin refusal control.
  const revertAction = requiredAction(workspace.actions, "profile.theme.revert");
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 28 },
      actions: workspace.actions,
    });
  } catch (cause) {
    workspace.source.dispose();
    throw cause;
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 28);
    const openProfiles = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Profiles" }),
    );
    assertAction(openProfiles, "pointer", "workspace.profiles");
    await renderer.user.idle();
    const initialFrame = renderer.screen.captureText();
    assert.ok(initialFrame.includes("Appearance: dark"), initialFrame);
    assert.ok(initialFrame.includes("Source: temporary draft"), initialFrame);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);

    const revert = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Revert theme" }),
    );
    assertAction(revert, "pointer", "profile.theme.revert");
    await renderer.user.idle();
    await workspace.source.whenIdle?.();
    await renderer.screen.waitForText(/Appearance: light/u, { attempts: 100 });
    assert.equal(revertActionCalls, 1);
    const previewFrame = renderer.screen.captureText();
    assert.ok(previewFrame.includes("Appearance: light"), previewFrame);
    assert.ok(previewFrame.includes("Source: inherited from theme-base"), previewFrame);

    const draft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(draft);
    assert.ok(draft.sections.appearance);
    assert.deepEqual(JSON.parse(JSON.stringify(draft.sections.appearance) ?? "null"), {
      source: { kind: "follow", profileId: "theme-base", section: "appearance" },
      local: { contrast: "high" },
    });
    assert.ok(draft.sections.pluginConfiguration?.local);
    assert.deepEqual(
      JSON.parse(JSON.stringify(draft.sections.pluginConfiguration.local) ?? "null"),
      { "unavailable.plugin": { mode: "opaque", payload: ["preserve", 7] } },
    );
    assert.equal(
      catalog.resolve("saved-reader", "profile-work").sections.appearance.values["theme"],
      "dark",
    );
    assert.equal(admittedAppearance.values["theme"], "dark");
    assert.equal(admittedAppearance.provenance["/theme"]?.profileId, "profile-work");

    const revertedDraft = draft;
    const revertCallsBeforeDisabledClick = revertActionCalls;
    const disabledRevert = renderer.screen.getByRole("button", { name: "Revert theme" });
    assert.equal(disabledRevert.node?.state.disabled, true);
    const blockedRevert = await renderer.user.clickTarget(disabledRevert);
    const draftAfterPointer = catalog.getDraft(editorClient, "profile-work");
    if (
      !blockedRevert.ok ||
      blockedRevert.value.command !== null ||
      revertActionCalls !== revertCallsBeforeDisabledClick ||
      draftAfterPointer !== revertedDraft
    ) {
      boundedNativeDiagnostic(
        context,
        JSON.stringify(
          {
            workspaceSourceWhenIdleAvailable: typeof workspace.source.whenIdle === "function",
            target: {
              nodeId: disabledRevert.nodeId,
              role: disabledRevert.role,
              name: disabledRevert.name,
              bounds: disabledRevert.node?.bounds,
              state: disabledRevert.node?.state,
            },
            pointerReceipt: blockedRevert.ok
              ? blockedRevert.value
              : { errorCode: blockedRevert.error.code },
            revertActionCalls,
            draftUnchanged: draftAfterPointer === revertedDraft,
            nativeAcknowledgement: renderer.native.acknowledgement,
            focus: renderer.screen.queryFocused(),
            frame: renderer.screen.captureText(),
          },
          (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
          2,
        ),
      );
    }
    assert.ok(blockedRevert.ok);
    assert.equal(blockedRevert.value.command, null);
    assert.equal(blockedRevert.value.route, "pointer");
    assert.equal(revertActionCalls, revertCallsBeforeDisabledClick);
    assert.equal(draftAfterPointer, revertedDraft);
    await revertAction();
    assert.equal(revertActionCalls, 1);
    assert.equal(catalog.getDraft(editorClient, "profile-work"), revertedDraft);

    const save = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(save, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await renderer.user.idle();
    assert.equal(catalog.getDraft(editorClient, "profile-work"), undefined);
    assert.equal(catalog.getDraftGuard(editorClient, "profile-work"), null);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    const saved = catalog.resolve("saved-reader", "profile-work");
    assert.equal(saved.sections.appearance.values["theme"], "light");
    assert.equal(saved.sections.appearance.provenance["/theme"]?.profileId, "theme-base");
    assert.equal(saved.sections.appearance.values["contrast"], "high");
    const savedPlugin = saved.sections.pluginConfiguration.values["unavailable.plugin"];
    assert.ok(savedPlugin && typeof savedPlugin === "object" && !Array.isArray(savedPlugin));
    assert.deepEqual(JSON.parse(JSON.stringify(savedPlugin) ?? "null"), {
      mode: "opaque",
      payload: ["preserve", 7],
    });
    assert.equal(admittedAppearance.values["theme"], "dark");
    assert.equal(admittedAppearance.provenance["/theme"]?.profileId, "profile-work");
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: renderer.screen.captureText(),
        focus: renderer.screen.queryFocused(),
      }),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.source.dispose();
  }
});

void test("appearance source snapshots stay independent until saved", async (context) => {
  const editorClient = "appearance-freeze-editor";
  const sourceClient = "appearance-freeze-source-editor";
  const staleClient = "appearance-freeze-stale-editor";
  const sourceSection = {
    values: { theme: "light", contrast: "normal" },
    provenance: {},
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "theme-base",
        available("theme-base", "Shared appearance", "base-1", {
          appearance: { local: { theme: "light", contrast: "normal" } },
        }),
      ],
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: {
            source: { kind: "follow", profileId: "theme-base", section: "appearance" },
            local: { contrast: "high" },
          },
          pluginConfiguration: {
            local: { "unavailable.plugin": { mode: "opaque", payload: ["preserve", 7] } },
          },
        }),
      ],
      [
        "profile-stale",
        available("profile-stale", "Stale", "stale-1", {
          appearance: {
            source: { kind: "follow", profileId: "theme-base", section: "appearance" },
          },
        }),
      ],
      [
        "profile-delete-source",
        available("profile-delete-source", "Delete source", "delete-source-1", {
          appearance: {
            source: { kind: "follow", profileId: "theme-base", section: "appearance" },
          },
        }),
      ],
      [
        "profile-snapshot",
        available("profile-snapshot", "Snapshot", "snapshot-1", {
          appearance: {
            source: { kind: "snapshot", section: sourceSection },
          },
        }),
      ],
      ["profile-none", available("profile-none", "None", "none-1", {})],
      [
        "profile-unknown-source",
        available("profile-unknown-source", "Unknown source", "unknown-source-1", {
          appearance: {
            source: { kind: "follow", profileId: "missing-base", section: "appearance" },
          },
        }),
      ],
    ]),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: {
          theme: { kind: "string", required: true },
          contrast: { kind: "string" },
        },
      },
    },
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "builtin", contrast: "builtin" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const admitted = catalog.admit("admitted-run", "profile-work");
  assert.equal(admitted.status, "admitted");
  if (admitted.status !== "admitted") throw new Error("profile was not admitted");
  const admittedAppearance = admitted.snapshot.profile.sections.appearance;

  catalog.openDraft(sourceClient, "theme-base");
  updateTheme(catalog, sourceClient, "theme-base", "dark");
  assert.equal(theme(catalog, "saved-reader", "theme-base"), "light");
  const staleDraft = catalog.openDraft(staleClient, "profile-stale");
  let freezeActionCalls = 0;
  const freezePeer = createProfileEditorPeer(catalog, editorClient);
  const freezeFollowedAppearance = freezePeer.freezeFollowedAppearance?.bind(freezePeer);
  assert.ok(freezeFollowedAppearance);

  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "appearance-runtime",
        historyId: "appearance-history",
        sessionId: "appearance-session",
      },
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot was rejected");
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: {
      ...freezePeer,
      freezeFollowedAppearance: (...args) => {
        freezeActionCalls++;
        return freezeFollowedAppearance(...args);
      },
    },
    requestResync: (reason) => {
      throw new Error(`unexpected resync request: ${reason}`);
    },
    sendFrame: async () => {},
  });
  // Keep the old host producer only for the intentional originless/stale refusal below.
  const freezeAction = requiredAction(workspace.actions, "profile.appearance.freeze");
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 28 },
      actions: workspace.actions,
    });
  } catch (cause) {
    workspace.source.dispose();
    throw cause;
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 28);
    const openProfiles = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Profiles" }),
    );
    assertAction(openProfiles, "pointer", "workspace.profiles");
    await renderer.user.idle();
    const initialFrame = renderer.screen.captureText();
    assert.ok(initialFrame.includes("Appearance: light"), initialFrame);
    assert.ok(initialFrame.includes("Source: inherited from theme-base"), initialFrame);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(catalog.getAppearanceSourceKind(editorClient, "profile-work"), "follow");

    const freeze = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Freeze appearance" }),
    );
    assertAction(freeze, "pointer", "profile.appearance.freeze");
    await renderer.screen.waitForText(/Appearance frozen in draft/u, { attempts: 100 });
    assert.equal(freezeActionCalls, 1);
    await renderer.user.idle();
    await workspace.source.whenIdle?.();

    const draft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(draft);
    const appearance = draft.sections.appearance;
    assert.ok(appearance);
    assert.equal(appearance.source?.kind, "snapshot");
    if (appearance.source?.kind !== "snapshot") throw new Error("appearance was not frozen");
    assert.deepEqual(JSON.parse(JSON.stringify(appearance.source.section) ?? "null"), {
      values: { theme: "light", contrast: "normal" },
      provenance: {
        "/theme": {
          kind: "saved",
          profileId: "theme-base",
          revision: "base-1",
          state: "value",
        },
        "/contrast": {
          kind: "saved",
          profileId: "theme-base",
          revision: "base-1",
          state: "value",
        },
      },
    });
    assert.deepEqual(JSON.parse(JSON.stringify(appearance.local) ?? "null"), {
      contrast: "high",
    });
    assert.deepEqual(
      JSON.parse(JSON.stringify(draft.sections.pluginConfiguration?.local) ?? "null"),
      { "unavailable.plugin": { mode: "opaque", payload: ["preserve", 7] } },
    );
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "light");
    assert.equal(admittedAppearance.values["theme"], "light");
    assert.equal(admittedAppearance.provenance["/theme"]?.revision, "base-1");

    assert.equal(catalog.saveDraft(sourceClient, "theme-base").status, "saved");
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "dark");
    assert.equal(theme(catalog, editorClient, "profile-work"), "light");
    assert.equal(admittedAppearance.values["theme"], "light");
    assert.equal(catalog.freezeFollowedAppearance(staleClient, "profile-stale").status, "conflict");
    assert.equal(catalog.getDraft(staleClient, "profile-stale"), staleDraft);
    assert.equal(catalog.getAppearanceSourceKind(staleClient, "profile-stale"), "follow");

    const repeatedFreeze = renderer.screen.getByRole("button", { name: "Already a snapshot" });
    assert.equal(repeatedFreeze.node?.state.disabled, true);
    const repeated = await renderer.user.clickTarget(repeatedFreeze);
    assert.ok(repeated.ok);
    assert.equal(repeated.value.command, null);
    assert.equal(freezeActionCalls, 1);
    assert.equal(catalog.getDraft(editorClient, "profile-work"), draft);
    await freezeAction();
    assert.equal(catalog.getDraft(editorClient, "profile-work"), draft);

    const save = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(save, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await renderer.user.idle();
    const saved = catalog.resolve("saved-reader", "profile-work");
    assert.equal(catalog.getDraft(editorClient, "profile-work"), undefined);
    assert.equal(catalog.getDraftGuard(editorClient, "profile-work"), null);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(saved.sections.appearance.values["theme"], "light");
    assert.equal(saved.sections.appearance.values["contrast"], "high");
    assert.equal(saved.sections.appearance.provenance["/theme"]?.profileId, "theme-base");
    assert.equal(saved.sections.appearance.provenance["/theme"]?.revision, "base-1");
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(saved.sections.pluginConfiguration.values["unavailable.plugin"]) ?? "null",
      ),
      { mode: "opaque", payload: ["preserve", 7] },
    );
    assert.equal(admittedAppearance.values["theme"], "light");

    catalog.openDraft("none-client", "profile-none");
    const noneDraft = catalog.getDraft("none-client", "profile-none");
    assert.ok(noneDraft);
    assert.equal(catalog.getAppearanceSourceKind("none-client", "profile-none"), "none");
    assert.equal(
      catalog.freezeFollowedAppearance("none-client", "profile-none").status,
      "not-followed",
    );
    assert.equal(catalog.getDraft("none-client", "profile-none"), noneDraft);
    catalog.openDraft("snapshot-client", "profile-snapshot");
    const snapshotDraft = catalog.getDraft("snapshot-client", "profile-snapshot");
    assert.ok(snapshotDraft);
    assert.equal(
      catalog.getAppearanceSourceKind("snapshot-client", "profile-snapshot"),
      "snapshot",
    );
    assert.equal(
      catalog.freezeFollowedAppearance("snapshot-client", "profile-snapshot").status,
      "not-followed",
    );
    assert.equal(catalog.getDraft("snapshot-client", "profile-snapshot"), snapshotDraft);
    assert.throws(() => catalog.openDraft("unknown-source-client", "profile-unknown-source"));
    assert.equal(
      catalog.freezeFollowedAppearance("unknown-source-client", "profile-unknown-source").status,
      "invalid",
    );
    assert.equal(catalog.getDraft("unknown-source-client", "profile-unknown-source"), undefined);

    const closedEditor = createProfileEditor(
      { id: "profile-stale", label: "Stale" },
      createProfileEditorPeer(catalog, "closed-editor"),
      () => {},
    );
    await readyEditor(closedEditor);
    const closedDraft = catalog.getDraft("closed-editor", "profile-stale");
    assert.ok(closedDraft);
    closedEditor.requestClose();
    closedEditor.freezeAppearance();
    assert.equal(catalog.getDraft("closed-editor", "profile-stale"), closedDraft);
    closedEditor.dispose();

    const disposedEditor = createProfileEditor(
      { id: "profile-stale", label: "Stale" },
      createProfileEditorPeer(catalog, "disposed-editor"),
      () => {},
    );
    await readyEditor(disposedEditor);
    const disposedDraft = catalog.getDraft("disposed-editor", "profile-stale");
    assert.ok(disposedDraft);
    disposedEditor.dispose();
    disposedEditor.freezeAppearance();
    assert.equal(catalog.getDraft("disposed-editor", "profile-stale"), disposedDraft);

    const pendingDelete = deferred<void>();
    const pendingDeleteEntered = deferred<void>();
    const pendingPeer: ProfileEditorPeer = {
      ...createProfileEditorPeer(catalog, "pending-editor"),
      deleteProfile: () => {
        pendingDeleteEntered.resolve();
        return pendingDelete.promise;
      },
    };
    const pendingEditor = createProfileEditor(
      { id: "profile-stale", label: "Stale" },
      pendingPeer,
      () => {},
    );
    await readyEditor(pendingEditor);
    let pendingRenderer: ReturnType<typeof testRender> | undefined;
    try {
      pendingRenderer = testRender(pendingEditor.source, {
        viewport: { columns: 40, rows: 28 },
        actionPolicy: "allow-unmanaged",
      });
      assert.equal(pendingRenderer.native.acknowledgement.accepted, true);
      const pendingDraft = catalog.getDraft("pending-editor", "profile-stale");
      assert.ok(pendingDraft);
      pendingEditor.requestDelete();
      pendingEditor.confirmDelete();
      await deleteBarrier(pendingDeleteEntered.promise, "actual peer delete entered");
      pendingEditor.freezeAppearance();
      assert.equal(catalog.getDraft("pending-editor", "profile-stale"), pendingDraft);
      pendingDelete.resolve();
      await deleteBarrier(
        pendingRenderer.screen.waitForText("Profile deleted · future defaults", { attempts: 100 }),
        "actual editor reached terminal deleted state before freeze refusal",
      );
      pendingEditor.freezeAppearance();
      assert.equal(catalog.getDraft("pending-editor", "profile-stale"), pendingDraft);
    } finally {
      pendingDelete.resolve();
      try {
        if (pendingRenderer) assert.equal(pendingRenderer.dispose().ok, true);
      } finally {
        pendingEditor.dispose();
      }
    }

    const unknownDeletePeer: ProfileEditorPeer = {
      ...createProfileEditorPeer(catalog, "unknown-delete-editor"),
      deleteProfile: () => Promise.reject(new Error("delete outcome unknown")),
    };
    const unknownDeleteEditor = createProfileEditor(
      { id: "profile-stale", label: "Stale" },
      unknownDeletePeer,
      () => {},
    );
    await readyEditor(unknownDeleteEditor);
    const unknownDeleteDraft = catalog.getDraft("unknown-delete-editor", "profile-stale");
    assert.ok(unknownDeleteDraft);
    unknownDeleteEditor.requestDelete();
    unknownDeleteEditor.confirmDelete();
    unknownDeleteEditor.freezeAppearance();
    assert.equal(catalog.getDraft("unknown-delete-editor", "profile-stale"), unknownDeleteDraft);
    await Promise.resolve();
    unknownDeleteEditor.freezeAppearance();
    assert.equal(catalog.getDraft("unknown-delete-editor", "profile-stale"), unknownDeleteDraft);
    unknownDeleteEditor.dispose();

    const deletedTargetEditor = createProfileEditor(
      { id: "profile-stale", label: "Stale" },
      createProfileEditorPeer(catalog, "deleted-target-editor"),
      () => {},
    );
    await readyEditor(deletedTargetEditor);
    const deletedTargetDraft = catalog.getDraft("deleted-target-editor", "profile-stale");
    assert.ok(deletedTargetDraft);
    catalog.deleteProfile("profile-stale");
    deletedTargetEditor.updateSelectedProfile({ id: "profile-stale", label: "Stale" });
    deletedTargetEditor.freezeAppearance();
    assert.equal(catalog.getDraft("deleted-target-editor", "profile-stale"), deletedTargetDraft);
    deletedTargetEditor.dispose();

    const deletedSourceDraft = catalog.openDraft("deleted-source-client", "profile-delete-source");
    catalog.deleteProfile("theme-base");
    assert.equal(
      catalog.freezeFollowedAppearance("deleted-source-client", "profile-delete-source").status,
      "conflict",
    );
    assert.equal(
      catalog.getDraft("deleted-source-client", "profile-delete-source"),
      deletedSourceDraft,
    );
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: renderer.screen.captureText(),
        focus: renderer.screen.queryFocused(),
      }),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.source.dispose();
  }
});

void test("appearance source choice previews identity and rejects cycles", async (context) => {
  const editorClient = "appearance-choice-editor";
  const sourceClient = "appearance-choice-source-editor";
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "appearance-shared",
        available("appearance-shared", "Shared appearance", "shared-1", {
          appearance: { local: { theme: "light", contrast: "high" } },
        }),
      ],
      [
        "appearance-next",
        available("appearance-next", "Shared appearance", "next-1", {
          appearance: { local: { theme: "dark", contrast: "high" } },
        }),
      ],
      [
        "appearance-cycle",
        available("appearance-cycle", "Cycle source", "cycle-1", {
          appearance: {
            source: { kind: "follow", profileId: "profile-work", section: "appearance" },
          },
        }),
      ],
      [
        "appearance-gone",
        available("appearance-gone", "Deleted source", "gone-1", {
          appearance: { local: { theme: "solarized" } },
        }),
      ],
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: {
            source: {
              kind: "follow",
              profileId: "appearance-shared",
              section: "appearance",
            },
            local: { contrast: "normal" },
          },
          pluginConfiguration: {
            local: { "unavailable.plugin": { payload: ["preserve", 7] } },
          },
        }),
      ],
      [
        "profile-stale",
        available("profile-stale", "Stale", "stale-1", {
          appearance: {
            source: {
              kind: "follow",
              profileId: "appearance-shared",
              section: "appearance",
            },
          },
        }),
      ],
    ]),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: {
          theme: { kind: "string", required: true },
          contrast: { kind: "string" },
        },
      },
    },
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "builtin", contrast: "builtin" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  catalog.deleteProfile("appearance-gone");
  updateTheme(catalog, sourceClient, "appearance-next", "solarized");
  const admitted = catalog.admit("appearance-choice-admitted", "profile-work");
  assert.equal(admitted.status, "admitted");
  if (admitted.status !== "admitted") throw new Error("profile was not admitted");
  const admittedAppearance = admitted.snapshot.profile.sections.appearance;

  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "appearance-choice-runtime",
        historyId: "appearance-choice-history",
        sessionId: "appearance-choice-session",
      },
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot was rejected");
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: createProfileEditorPeer(catalog, editorClient),
    requestResync: (reason) => {
      throw new Error(`unexpected resync request: ${reason}`);
    },
    sendFrame: async () => {},
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 28 },
      actions: workspace.actions,
    });
  } catch (cause) {
    workspace.source.dispose();
    throw cause;
  }

  async function chooseSource(sourceProfileId: string): Promise<void> {
    const input = renderer.screen.getByRole("textbox", { name: "Appearance follow source ID" });
    const focused = await renderer.user.clickTarget(input);
    if (!focused.ok) throw new Error(focused.error.code);
    const filled = await renderer.user.fill(sourceProfileId);
    if (!filled.ok) throw new Error(filled.error.code);
    const followButton = renderer.screen.getByRole("button", { name: "Follow appearance source" });
    assert.ok((input.node?.bounds?.width ?? 0) > 0);
    assert.ok((followButton.node?.bounds?.width ?? 0) > 0);
    assert.equal(followButton.node?.state.disabled, false);
    const follow = await renderer.user.clickTarget(followButton);
    assertAction(follow, "pointer", "profile.appearance.follow");
    await renderer.user.idle();
    await workspace.source.whenIdle?.();
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 28);
    const openProfiles = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Profiles" }),
    );
    assertAction(openProfiles, "pointer", "workspace.profiles");
    await renderer.user.idle();
    const initialFrame = renderer.screen.captureText();
    assert.ok(initialFrame.includes("Appearance: light"), initialFrame);
    assert.ok(initialFrame.includes("Source: from appearance-shared"), initialFrame);
    for (const control of [
      renderer.screen.getByRole("button", { name: "Close editor" }),
      renderer.screen.getByRole("button", { name: "Revert theme" }),
      renderer.screen.getByRole("button", { name: "Freeze appearance" }),
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
      renderer.screen.getByRole("button", { name: "Delete profile" }),
      renderer.screen.getByRole("textbox", { name: "New profile name" }),
      renderer.screen.getByRole("button", { name: "Create profile" }),
    ]) {
      const bounds = control.node?.bounds;
      const detail = JSON.stringify({
        control: diagnosticControl(control),
        viewport: { columns: 40, rows: 28 },
        frame: initialFrame,
      });
      assert.ok(
        bounds &&
          bounds.height > 0 &&
          bounds.width > 0 &&
          bounds.column >= 0 &&
          bounds.row >= 0 &&
          bounds.column + bounds.width <= 40 &&
          bounds.row + bounds.height <= 28,
        detail,
      );
    }

    await chooseSource("appearance-next");
    const preview = catalog.resolve(editorClient, "profile-work");
    assert.equal(preview.sections.appearance.values["theme"], "dark");
    assert.equal(preview.sections.appearance.values["contrast"], "normal");
    assert.equal(preview.sections.appearance.provenance["/theme"]?.profileId, "appearance-next");
    assert.equal(preview.sections.appearance.provenance["/theme"]?.revision, "next-1");
    assert.equal(preview.sections.appearance.provenance["/contrast"]?.profileId, "profile-work");
    assert.equal(preview.sections.appearance.provenance["/contrast"]?.kind, "draft");
    assert.ok(renderer.screen.captureText().includes("Appearance: dark"));
    assert.ok(renderer.screen.captureText().includes("Source: inherited from appearance-next"));
    assert.equal(theme(catalog, sourceClient, "appearance-next"), "solarized");
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "light");
    assert.equal(admittedAppearance.values["theme"], "light");

    const draftBeforeDeletedChoice = catalog.getDraft(editorClient, "profile-work");
    assert.ok(draftBeforeDeletedChoice);
    await chooseSource("appearance-gone");
    assert.ok(renderer.screen.captureText().includes("Source deleted · draft kept"));
    assert.deepEqual(
      catalog.setAppearanceFollowSource(editorClient, "profile-work", "appearance-gone"),
      {
        status: "invalid",
        reason: "deleted-source",
        error: "appearance source profile appearance-gone is deleted",
      },
    );
    assert.equal(catalog.getDraft(editorClient, "profile-work"), draftBeforeDeletedChoice);
    assert.equal(
      catalog.getAppearanceFollowSourceId(editorClient, "profile-work"),
      "appearance-next",
    );
    const saveAfterDeletedChoice = renderer.screen.getByRole("button", {
      name: "Save ALL profile changes",
    });
    assert.equal(saveAfterDeletedChoice.node?.state.disabled, true);
    const blockedDeletedSave = await renderer.user.clickTarget(saveAfterDeletedChoice);
    assert.ok(blockedDeletedSave.ok);
    assert.equal(blockedDeletedSave.value.command, null);
    assert.equal(catalog.getDraft(editorClient, "profile-work"), draftBeforeDeletedChoice);
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "light");

    await chooseSource("appearance-cycle");
    const invalidFrame = renderer.screen.captureText();
    assert.ok(invalidFrame.includes("Source cycle rejected · draft kept"));
    assert.ok(invalidFrame.includes("Preview rejected · saved value kept"));
    assert.equal(
      catalog.resolve(editorClient, "profile-work").draftError,
      "section inheritance cycle at profile-work/appearance",
    );
    const invalidDraft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(invalidDraft);
    assert.equal(
      catalog.getAppearanceFollowSourceId(editorClient, "profile-work"),
      "appearance-cycle",
    );
    assert.equal(
      JSON.parse(JSON.stringify(invalidDraft.sections.pluginConfiguration?.local) ?? "null")[
        "unavailable.plugin"
      ].payload[0],
      "preserve",
    );
    assert.equal(catalog.saveDraft(editorClient, "profile-work").status, "invalid");
    assert.equal(catalog.getDraft(editorClient, "profile-work"), invalidDraft);
    const disabledSave = renderer.screen.getByRole("button", { name: "Save ALL profile changes" });
    assert.equal(disabledSave.node?.state.disabled, true);
    const blockedSave = await renderer.user.clickTarget(disabledSave);
    assert.ok(blockedSave.ok);
    assert.equal(blockedSave.value.command, null);
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "light");
    assert.equal(admittedAppearance.values["theme"], "light");

    await chooseSource("appearance-next");
    assert.equal(catalog.resolve(editorClient, "profile-work").draftError, undefined);
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "light");
    assert.equal(admittedAppearance.values["theme"], "light");
    const guardBeforeSave = catalog.getDraftGuard(editorClient, "profile-work");
    assert.ok(guardBeforeSave);
    const save = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(save, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await renderer.user.idle();
    const saved = catalog.resolve("saved-reader", "profile-work");
    assert.equal(catalog.getDraft(editorClient, "profile-work"), undefined);
    assert.equal(catalog.getDraftGuard(editorClient, "profile-work"), null);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(saved.sections.appearance.values["theme"], "dark");
    assert.equal(saved.sections.appearance.values["contrast"], "normal");
    assert.equal(saved.sections.appearance.provenance["/theme"]?.profileId, "appearance-next");
    assert.equal(saved.sections.appearance.provenance["/theme"]?.revision, "next-1");
    assert.equal(saved.sections.appearance.provenance["/contrast"]?.profileId, "profile-work");
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(saved.sections.pluginConfiguration.values["unavailable.plugin"]) ?? "null",
      ),
      { payload: ["preserve", 7] },
    );
    assert.equal(admittedAppearance.values["theme"], "light");

    const reentry = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Open profile editor" }),
    );
    assertAction(reentry, "pointer", "profile.editor.open");
    await renderer.user.idle();
    await workspace.source.whenIdle?.();
    const nextGuard = catalog.getDraftGuard(editorClient, "profile-work");
    assert.ok(nextGuard);
    assert.notEqual(nextGuard.lifetime, guardBeforeSave.lifetime);
    await chooseSource("appearance-shared");
    const secondPreview = catalog.resolve(editorClient, "profile-work");
    assert.equal(secondPreview.sections.appearance.values["theme"], "light");
    assert.equal(
      secondPreview.sections.appearance.provenance["/theme"]?.profileId,
      "appearance-shared",
    );
    assert.equal(
      catalog.getAppearanceFollowSourceId(editorClient, "profile-work"),
      "appearance-shared",
    );
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "dark");
    assert.equal(admittedAppearance.values["theme"], "light");
    const secondSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(secondSave, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await renderer.user.idle();
    const savedAgain = catalog.resolve("saved-reader", "profile-work");
    assert.equal(catalog.getDraft(editorClient, "profile-work"), undefined);
    assert.equal(catalog.getDraftGuard(editorClient, "profile-work"), null);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(savedAgain.sections.appearance.values["theme"], "light");
    assert.equal(savedAgain.sections.appearance.values["contrast"], "normal");
    assert.equal(
      savedAgain.sections.appearance.provenance["/theme"]?.profileId,
      "appearance-shared",
    );
    assert.equal(savedAgain.sections.appearance.provenance["/theme"]?.revision, "shared-1");
    assert.equal(admittedAppearance.values["theme"], "light");

    const staleClient = "appearance-choice-stale-editor";
    catalog.openDraft(staleClient, "profile-stale");
    assert.equal(
      catalog.setAppearanceFollowSource(staleClient, "profile-stale", "appearance-next").status,
      "updated",
    );
    assert.equal(catalog.saveDraft(sourceClient, "appearance-next").status, "saved");
    const staleDraft = catalog.getDraft(staleClient, "profile-stale");
    assert.ok(staleDraft);
    assert.equal(catalog.saveDraft(staleClient, "profile-stale").status, "conflict");
    assert.equal(catalog.getDraft(staleClient, "profile-stale"), staleDraft);
    assert.equal(
      catalog.resolve("saved-reader", "profile-stale").sections.appearance.values["theme"],
      "light",
    );
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: renderer.screen.captureText(),
        focus: renderer.screen.queryFocused(),
      }),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.source.dispose();
  }
});

void test("appearance detach preserves local values and admitted snapshots", async (context) => {
  const editorClient = "appearance-detach-editor";
  const sourceClient = "appearance-detach-source-editor";
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "appearance-base",
        available("appearance-base", "Shared appearance", "base-1", {
          appearance: { local: { theme: "light", contrast: "high" } },
        }),
      ],
      [
        "appearance-cycle",
        available("appearance-cycle", "Cycle source", "cycle-1", {
          appearance: {
            source: { kind: "follow", profileId: "profile-work", section: "appearance" },
          },
        }),
      ],
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: {
            source: { kind: "follow", profileId: "appearance-base", section: "appearance" },
            local: { contrast: "normal" },
          },
          pluginConfiguration: {
            local: { "unavailable.plugin": { mode: "opaque", payload: ["preserve", 7] } },
          },
        }),
      ],
    ]),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: {
          theme: { kind: "string", required: true },
          contrast: { kind: "string" },
        },
      },
    },
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "builtin", contrast: "builtin" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
  const admitted = catalog.admit("appearance-detach-admitted", "profile-work");
  assert.equal(admitted.status, "admitted");
  if (admitted.status !== "admitted") throw new Error("profile was not admitted");
  const admittedAppearance = admitted.snapshot.profile.sections.appearance;
  let detachActionCalls = 0;
  const detachPeer = createProfileEditorPeer(catalog, editorClient);
  const detachAppearanceSource = detachPeer.detachAppearanceSource?.bind(detachPeer);
  assert.ok(detachAppearanceSource);

  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "appearance-detach-runtime",
        historyId: "appearance-detach-history",
        sessionId: "appearance-detach-session",
      },
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot was rejected");
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: {
      ...detachPeer,
      detachAppearanceSource: (...args) => {
        detachActionCalls++;
        return detachAppearanceSource(...args);
      },
    },
    requestResync: (reason) => {
      throw new Error(`unexpected resync request: ${reason}`);
    },
    sendFrame: async () => {},
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 28 },
      actions: workspace.actions,
    });
  } catch (cause) {
    workspace.source.dispose();
    throw cause;
  }

  async function chooseSource(sourceProfileId: string): Promise<void> {
    const input = renderer.screen.getByRole("textbox", { name: "Appearance follow source ID" });
    const focused = await renderer.user.clickTarget(input);
    if (!focused.ok) throw new Error(focused.error.code);
    const filled = await renderer.user.fill(sourceProfileId);
    if (!filled.ok) throw new Error(filled.error.code);
    const follow = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Follow appearance source" }),
    );
    assertAction(follow, "pointer", "profile.appearance.follow");
    await renderer.user.idle();
    await workspace.source.whenIdle?.();
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 28);
    const openProfiles = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Profiles" }),
    );
    assertAction(openProfiles, "pointer", "workspace.profiles");
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes("Appearance: light"));
    assert.ok(renderer.screen.captureText().includes("Source: inherited from appearance-base"));

    const observeDetach = (phase: string, result?: Parameters<typeof assertAction>[0]): void =>
      boundedNativeDiagnostic(
        context,
        JSON.stringify(
          {
            phase,
            viewport: { columns: 40, rows: 28 },
            peerEffectCalls: detachActionCalls,
            sourceKind: catalog.getAppearanceSourceKind(editorClient, "profile-work") ?? null,
            theme: theme(catalog, editorClient, "profile-work"),
            guardState: catalog.getEditorState(editorClient, "profile-work"),
            control: diagnosticControl(
              renderer.screen.queryByRole("button", { name: "Detach appearance" }),
            ),
            publishedCommandTargets: renderer.output.interaction.commandTargets
              .filter(({ semanticCommandId }) => semanticCommandId === "profile.appearance.detach")
              .slice(0, 4),
            readiness:
              "Workspace exposes no editor saving/ready flag; guard/control/catalog/targets are separate observations",
            receipt:
              result?.ok === true
                ? {
                    route: result.value.route,
                    command: result.value.command,
                    handled: result.value.handled,
                  }
                : result?.ok === false
                  ? result.error
                  : null,
            frame: renderer.screen.captureText().slice(0, 4096),
          },
          (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        ),
      );
    observeDetach("before first detach pointer");
    const detach = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Detach appearance" }),
    );
    observeDetach("after first detach receipt before verification/idle", detach);
    assertAction(detach, "pointer", "profile.appearance.detach");
    await renderer.user.idle();
    await workspace.source.whenIdle?.();
    await renderer.screen.waitForText(/Appearance detached in draft/u, { attempts: 100 });
    assert.equal(detachActionCalls, 1);
    observeDetach("after existing detach idle before feedback/effect assertions");
    assert.ok(renderer.screen.captureText().includes("Appearance detached in draft"));
    const detachedDraft = catalog.getDraft(editorClient, "profile-work");
    assert.ok(detachedDraft);
    assert.equal(detachedDraft.sections.appearance?.source?.kind, "none");
    assert.deepEqual(
      JSON.parse(JSON.stringify(detachedDraft.sections.appearance?.local) ?? "null"),
      { contrast: "normal" },
    );
    assert.deepEqual(
      JSON.parse(JSON.stringify(detachedDraft.sections.pluginConfiguration?.local) ?? "null"),
      { "unavailable.plugin": { mode: "opaque", payload: ["preserve", 7] } },
    );
    const preview = catalog.resolve(editorClient, "profile-work");
    assert.equal(preview.sections.appearance.values["theme"], "builtin");
    assert.equal(preview.sections.appearance.values["contrast"], "normal");
    assert.equal(preview.sections.appearance.provenance["/theme"]?.kind, "builtin");
    assert.equal(preview.sections.appearance.provenance["/contrast"]?.kind, "draft");
    assert.ok(renderer.screen.captureText().includes("Source: built-in"));
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "light");
    assert.equal(
      catalog.resolve("saved-reader", "profile-work").sections.appearance.provenance["/theme"]
        ?.profileId,
      "appearance-base",
    );
    assert.equal(admittedAppearance.values["theme"], "light");

    catalog.openDraft(sourceClient, "appearance-base");
    updateTheme(catalog, sourceClient, "appearance-base", "dark");
    assert.equal(catalog.saveDraft(sourceClient, "appearance-base").status, "saved");
    assert.equal(theme(catalog, editorClient, "profile-work"), "builtin");
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "dark");
    assert.equal(admittedAppearance.values["theme"], "light");

    await chooseSource("appearance-cycle");
    assert.equal(
      catalog.resolve(editorClient, "profile-work").draftError,
      "section inheritance cycle at profile-work/appearance",
    );
    assert.ok(renderer.screen.captureText().includes("Source cycle rejected"));
    const fixCycle = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Detach appearance" }),
    );
    assertAction(fixCycle, "pointer", "profile.appearance.detach");
    await renderer.user.idle();
    await workspace.source.whenIdle?.();
    await renderer.screen.waitForText(/Appearance detached in draft/u, { attempts: 100 });
    assert.equal(detachActionCalls, 2);
    assert.equal(catalog.resolve(editorClient, "profile-work").draftError, undefined);
    assert.equal(catalog.getAppearanceSourceKind(editorClient, "profile-work"), "none");
    assert.equal(theme(catalog, editorClient, "profile-work"), "builtin");
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "dark");
    assert.equal(admittedAppearance.values["theme"], "light");

    const disabledDetach = renderer.screen.getByRole("button", { name: "Already detached" });
    assert.equal(disabledDetach.node?.state.disabled, true);
    const blockedDetach = await renderer.user.clickTarget(disabledDetach);
    assert.ok(blockedDetach.ok);
    assert.equal(blockedDetach.value.command, null);
    assert.equal(detachActionCalls, 2);
    assert.equal(theme(catalog, editorClient, "profile-work"), "builtin");
    assert.equal(admittedAppearance.values["theme"], "light");

    const save = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(save, "pointer", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    await renderer.user.idle();
    const saved = catalog.resolve("saved-reader", "profile-work");
    assert.equal(saved.sections.appearance.values["theme"], "builtin");
    assert.equal(saved.sections.appearance.values["contrast"], "normal");
    assert.equal(saved.sections.appearance.provenance["/theme"]?.kind, "builtin");
    assert.equal(saved.sections.appearance.provenance["/contrast"]?.profileId, "profile-work");
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(saved.sections.pluginConfiguration.values["unavailable.plugin"]) ?? "null",
      ),
      { mode: "opaque", payload: ["preserve", 7] },
    );
    assert.equal(catalog.getAppearanceSourceKind(editorClient, "profile-work"), undefined);
    assert.equal(catalog.hasUnsavedChanges(editorClient, "profile-work"), false);
    assert.equal(catalog.getDraft(editorClient, "profile-work"), undefined);
    assert.equal(catalog.getDraftGuard(editorClient, "profile-work"), null);
    assert.equal(admittedAppearance.values["theme"], "light");

    updateTheme(catalog, sourceClient, "appearance-base", "solarized");
    assert.equal(catalog.saveDraft(sourceClient, "appearance-base").status, "saved");
    assert.equal(theme(catalog, "saved-reader", "profile-work"), "builtin");
    assert.equal(admittedAppearance.values["theme"], "light");
  } catch (cause) {
    boundedNativeDiagnostic(
      context,
      JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: renderer.screen.captureText(),
        focus: renderer.screen.queryFocused(),
      }),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.source.dispose();
  }
});

void test("retained profile callbacks cannot mutate or save a replacement profile or session", async () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      ["owner-a", available("owner-a", "Owner A", "1", {})],
      ["owner-b", available("owner-b", "Owner B", "1", {})],
    ]),
    schemas,
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  let owner = "session-a";
  const peer = createProfileEditorPeer(catalog, "retained-callback-editor");
  const editor = createProfileEditor(
    { id: "owner-a", label: "Owner A" },
    peer,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => owner,
  );
  const renderer = testRender(editor.source, {
    viewport: { columns: 80, rows: 30 },
    actions: {},
  });
  try {
    await readyEditor(editor);
    const oldSave = editor.save;
    const oldDiscard = editor.discard;
    const oldToggle = editor.toggleTheme;
    editor.updateSelectedProfile({ id: "owner-b", label: "Owner B" });
    await readyEditor(editor);
    await editor.toggleTheme();
    assert.equal(editor.appearancePreview()?.theme, "dark");
    await oldSave();
    await oldDiscard();
    await oldToggle();
    assert.equal(editor.appearancePreview()?.profileId, "owner-b");
    assert.equal(editor.appearancePreview()?.theme, "dark");
    assert.equal(theme(catalog, "observer", "owner-b"), "light");
    assert.equal(catalog.hasUnsavedChanges("retained-callback-editor", "owner-b"), true);

    const previousSessionSave = editor.save;
    const previousSessionDiscard = editor.discard;
    const previousSessionToggle = editor.toggleTheme;
    owner = "session-b";
    editor.source.invalidate();
    await renderer.user.idle();
    await previousSessionSave();
    await previousSessionDiscard();
    await previousSessionToggle();
    assert.equal(editor.appearancePreview()?.theme, "dark");
    assert.equal(theme(catalog, "observer", "owner-b"), "light");
    assert.equal(catalog.hasUnsavedChanges("retained-callback-editor", "owner-b"), true);

    await editor.save();
    assert.equal(theme(catalog, "observer", "owner-b"), "dark");
    assert.equal(catalog.hasUnsavedChanges("retained-callback-editor", "owner-b"), false);
    assert.equal(theme(catalog, "observer", "owner-a"), "light");
  } finally {
    renderer.dispose();
    editor.dispose();
  }
});

void test("StrictMode profile editor remount saves once per user activation", async () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas,
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  assert.equal(catalog.createProfile("strict-profile", "Strict profile").status, "created");
  const peer = createProfileEditorPeer(catalog, "strict-editor");
  const save = peer.saveProfileEditor;
  assert.ok(save);
  let saves = 0;
  for (let mount = 0; mount < 2; mount++) {
    const editor = createProfileEditor(
      { id: "strict-profile", label: "Strict profile" },
      {
        ...peer,
        saveProfileEditor(...args) {
          saves++;
          return save(...args);
        },
      },
      () => {},
    );
    const renderer = testRender(editor.source, {
      viewport: { columns: 100, rows: 32 },
      actions: {
        ...editor.actions,
        "profile.theme.toggle": () => editor.toggleTheme(),
        "profile.save": () => editor.save(),
      },
    });
    try {
      await readyEditor(editor);
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(saves, mount);
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("switch", { name: "Dark appearance" }),
          )
        ).ok,
      );
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
          )
        ).ok,
      );
      await editor.source.whenIdle();
      assert.equal(saves, mount + 1);
      assert.equal(catalog.hasUnsavedChanges("strict-editor", "strict-profile"), false);
    } finally {
      renderer.dispose();
      editor.dispose();
    }
  }
});

void test("package settings edit through native keyboard and pointer remains a draft until Save", async (context) => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(),
    schemas: {
      ...schemas,
      appearance: {
        kind: "object",
        fields: {
          theme: { kind: "string", required: true },
          ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
        },
      },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  assert.equal(catalog.createProfile("settings", "Package settings").status, "created");
  const peer = createProfileEditorPeer(catalog, "native-settings-editor");
  const editor = createProfileEditor({ id: "settings", label: "Package settings" }, peer, () => {});
  const renderer = testRender(editor.source, {
    viewport: { columns: 120, rows: 40 },
    actions: {
      ...editor.actions,
      "profile.pluginConfiguration.section": () => editor.showPluginConfigurationControls(),
      "profile.save": () => editor.save(),
    },
  });
  const settings = [
    {
      origin: "local:sypi-search-fetch",
      packageId: "search-fetch",
      value: {
        fetch: { destinationId: "documentation", destinationRevision: "reviewed-destination" },
      },
    },
  ];
  try {
    await readyEditor(editor);
    await renderer.user.idle();
    assertAction(
      await renderer.user.clickTarget(
        renderer.screen.getByRole("button", {
          name: "Show plugin configuration controls",
        }),
      ),
      "pointer",
      "profile.pluginConfiguration.section",
    );
    await renderer.user.idle();
    await editor.source.whenIdle();
    assertAction(
      await renderer.user.clickTarget(
        renderer.screen.getByRole("button", {
          name: "Review package settings",
        }),
      ),
      "pointer",
      "profile.pluginSettings.review",
    );
    await renderer.screen.waitForText(/Package settings read back/u);
    await editor.source.whenIdle();
    const input = renderer.screen.getByRole("textbox", {
      name: "Package settings (JSON origin/packageId/value list)",
    });
    const focused = await renderer.user.clickTarget(input);
    assert.ok(focused.ok);
    assert.ok((await renderer.user.fill(JSON.stringify(settings))).ok);
    await renderer.user.idle();
    assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    const apply = renderer.screen.getByRole("button", { name: "Apply package settings to draft" });
    assert.equal(renderer.screen.queryFocused(), apply.nodeId);
    assertAction(
      await renderer.user.keyboard({ key: "Enter" }),
      "keyboard",
      "profile.pluginSettings.apply",
    );
    await renderer.screen.waitForText(/Package settings updated in draft/u);
    await editor.source.whenIdle();
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          catalog.resolve("native-settings-editor", "settings").sections.pluginConfiguration.values[
            "hostSettings"
          ],
        ) ?? "null",
      ),
      settings,
    );
    assert.equal(
      catalog.resolve("observer", "settings").sections.pluginConfiguration.values["hostSettings"],
      undefined,
    );
    assertAction(
      await renderer.user.clickTarget(
        renderer.screen.getByRole("button", {
          name: "Save ALL profile changes",
        }),
      ),
      "pointer",
      "profile.save",
    );
    await renderer.screen.waitForText(/Saved/u);
    await editor.source.whenIdle();
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          catalog.resolve("observer", "settings").sections.pluginConfiguration.values[
            "hostSettings"
          ],
        ) ?? "null",
      ),
      settings,
    );
  } catch (error) {
    boundedNativeDiagnostic(context, renderer.screen.captureText());
    throw error;
  } finally {
    renderer.dispose();
    editor.dispose();
  }
});
