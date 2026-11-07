import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { RemoteWorkspaceSnapshot } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type {
  FieldProvenance,
  ProfileDefinition,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor, type ProfileEditorPeer } from "./editor.tsx";
import { baseCommandId } from "../../../../tests/helpers/action-spy.ts";
await prepareReactSurfaces();

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      // Bindings are optional as in the runtime: built-in credentials are never inherited.
      credentialReference: { kind: "string", binding: "credential" },
      modelReference: { kind: "string", binding: "model" },
    },
  },
  appearance: {
    kind: "object",
    fields: { theme: { kind: "string", required: true } },
  },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function createdProfile(
  result: ReturnType<ProfileDraftCatalog["createProfile"]>,
): ProfileDefinition {
  if (result.status !== "created") throw new Error(result.error);
  return result.profile;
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

function assertAction(
  action: Awaited<ReturnType<ReturnType<typeof testRender>["user"]["clickTarget"]>>,
  commandId: string,
): void {
  if (!action.ok)
    throw new Error(`${action.error.code}: ${action.error.cause?.message ?? "failed"}`);
  assert.equal(action.value.route, "pointer");
  assert.equal(baseCommandId(action.value.command?.commandId), commandId);
  assert.equal(action.value.pointer?.activated, true);
}

/** Joins visible rows so narrow-viewport wrapping does not split a phrase. */
/** The Settings shell paints its 26-column section nav beside the content; only the content wraps. */
const SHELL_NAV_COLUMNS = 26;

function contentRows(frame: string): string[] {
  const rows = frame.split("\n");
  const shell = rows.some((row) => row.includes("Keybindings"));
  return rows.map((row) => (shell ? row.slice(SHELL_NAV_COLUMNS) : row).trim());
}

function unwrapped(frame: string): string {
  return contentRows(frame).join("");
}

/** A phrase split at a space (word wrap) or inside a word (character wrap) is still visible. */
function showsPhrase(frame: string, phrase: string): boolean {
  const rows = contentRows(frame);
  return rows.join("").includes(phrase) || rows.join(" ").includes(phrase);
}

function assertVisibleProvenance(
  frame: string,
  label: string,
  source: FieldProvenance | undefined,
): void {
  assert.ok(source, `${label} provenance is unavailable`);
  const visibleRows = unwrapped(frame);
  const owner = source.profileId ?? "configured";
  const heading = visibleRows.indexOf(`${label}: ${source.kind}`);
  const ownerIndex = visibleRows.indexOf(owner, heading + label.length + source.kind.length + 2);
  const separatorIndex = visibleRows.indexOf("@", ownerIndex + owner.length);
  const revisionIndex = visibleRows.indexOf(source.revision, separatorIndex + 1);
  assert.ok(heading >= 0, frame);
  assert.ok(ownerIndex > heading, frame);
  assert.ok(separatorIndex > ownerIndex, frame);
  assert.ok(revisionIndex > separatorIndex, frame);
}

void test("profile auth inheritance controls keep independent section sources", async (t) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-auth-inheritance-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });

  const catalog = openPrivateProfileCatalog({
    profiles: new Map(),
    schemas,
    builtin: {
      revision: "configured-1",
      sections: {
        authReferences: {
          credentialReference: "configured-credential",
          modelReference: "configured-model",
        },
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: {
      credential: new Set(["configured-credential"]),
      model: new Set(["configured-model"]),
    },
    stateDirectory,
    workspaceDirectory,
  });

  const workProfile = createdProfile(
    catalog.createProfile(randomUUID(), "Work", {
      authReferences: { local: { modelReference: "configured-model" } },
    }),
  );
  let authSourceProfile = createdProfile(
    catalog.createProfile(randomUUID(), "Authentication source", {
      authReferences: {
        local: {
          credentialReference: "configured-credential",
          modelReference: "configured-model",
        },
      },
      appearance: { local: { theme: "light" } },
    }),
  );
  const appearanceSourceProfile = createdProfile(
    catalog.createProfile(randomUUID(), "Appearance source", {
      appearance: { local: { theme: "dark" } },
    }),
  );
  const initialAuthSourceRevision = authSourceProfile.revision;
  assert.equal(workProfile.id.length, 36);
  assert.equal(authSourceProfile.id.length, 36);
  assert.equal(appearanceSourceProfile.id.length, 36);
  assert.equal(authSourceProfile.revision.length, 42);
  assert.ok(authSourceProfile.revision.startsWith("saved:"));
  const profileCommandIds = new Map(
    catalog.listProfiles().map(({ id }) => [id, `profile.select.${randomUUID()}`]),
  );
  const clientId = "auth-editor";
  const sourceClientId = "auth-source-editor";
  const catalogPeer = createProfileEditorPeer(catalog, clientId);
  const peer: ProfileEditorPeer = {
    ...catalogPeer,
    listProfiles: () =>
      catalog.listProfiles().map(({ id, displayName }) => ({ id, label: displayName })),
    profileCommandId: (profileId) => {
      const commandId = profileCommandIds.get(profileId);
      if (!commandId) throw new Error("profile selector command is unavailable");
      return commandId;
    },
    async selectProfile(profileId) {
      const entry = catalog.loadProfile(profileId);
      if (entry?.status !== "available") throw new Error("selected profile is unavailable");
      catalog.openDraft(clientId, profileId);
      return selectedProfileSnapshot(entry.definition, catalog.listProfiles());
    },
  };
  const editor = createProfileEditor(
    { id: authSourceProfile.id, label: authSourceProfile.displayName },
    peer,
    () => {},
  );
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = renderView(editor.source, {
      viewport: { columns: 100, rows: 48 },
    });
  } catch (cause) {
    editor.dispose();
    throw cause;
  }

  /** The Settings shell shows one section at a time; harmless where the compact editor is shown. */
  async function show(id: "profiles" | "models" | "appearance"): Promise<void> {
    editor.showShellSection(id);
    await editor.source.whenIdle();
    await renderer.user.idle();
  }

  async function chooseSource(
    label: string,
    sourceProfileId: string,
    buttonName: string,
    commandId: string,
  ): Promise<void> {
    await show(label.startsWith("Auth") ? "models" : "appearance");
    if (!label.startsWith("Auth")) {
      // The follow source lives in the collapsed Advanced group.
      const advanced = renderer.screen.queryByRole("button", {
        name: /^Advanced appearance$/u,
      });
      if (advanced) {
        assert.ok((await renderer.user.clickTarget(advanced)).ok);
        await renderer.user.idle();
      }
    }
    const input = renderer.screen.getByRole("textbox", { name: label });
    const focused = await renderer.user.clickTarget(input);
    if (!focused.ok) throw new Error(focused.error.code);
    await renderer.user.idle();
    const filled = await renderer.user.fill(sourceProfileId);
    if (!filled.ok)
      throw new Error(
        `${filled.error.code}: ${label} ${JSON.stringify(input.node?.bounds)}\n${renderer.screen.captureText()}`,
      );
    const action = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: buttonName }),
    );
    assertAction(action, commandId);
    await renderer.user.idle();
    await editor.source.whenIdle();
  }

  function assertReachable(
    role: "button" | "textbox",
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

  function assertCompactAuthControls(
    columns: number,
    rows: number,
    detailToggleName: string,
  ): void {
    assertReachable("button", "Saved profiles", columns, rows);
    assertReachable("textbox", "Auth reference follow source ID", columns, rows);
    assertReachable("button", "Follow auth references", columns, rows);
    assertReachable("button", "Freeze auth references", columns, rows);
    assertReachable("button", "Detach auth references", columns, rows);
    assertReachable("button", "Save ALL profile changes", columns, rows);
    assertReachable("button", "Discard ALL profile changes", columns, rows);
    assertReachable("button", "Create profile", columns, rows);
    assertReachable("button", "Save as copy", columns, rows);
    assertReachable("textbox", "New profile name", columns, rows);
    assertReachable("button", detailToggleName, columns, rows);
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 48);
    await renderer.screen.waitFor(() => editor.appearancePreview() !== undefined);
    await show("profiles");
    await renderer.screen.waitFor(() =>
      /ALL profile changes:/u.test(renderer.screen.captureText()),
    );
    await renderer.screen.waitFor(
      () =>
        renderer.screen.getByRole("button", { name: "Saved profiles" }).node?.state.disabled ===
        false,
    );

    const profilesControl = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Saved profiles" }),
    );
    assertAction(profilesControl, "profile.select.open");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const workCommandId = profileCommandIds.get(workProfile.id);
    assert.ok(workCommandId);
    const selectWork = await renderer.user.clickTarget(
      renderer.screen.getByRole("option", { name: "Work" }),
    );
    assertAction(selectWork, workCommandId);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Profile: Work"));

    await show("models");
    const initial = renderer.screen.captureText();
    assert.ok(initial.includes("Auth references: local / configured"), initial);
    const initialProfile = catalog.resolve(clientId, workProfile.id);
    // Built-in auth references are not inherited (SYPI-21), so Work starts without a credential.
    assert.equal(
      initialProfile.sections.authReferences.provenance["/credentialReference"],
      undefined,
    );
    assert.ok(showsPhrase(initial, "Credential reference source: unavailable"), initial);
    assert.ok(!initial.includes("configured-credential"), initial);
    assert.ok(!initial.includes("configured-model"), initial);
    assert.equal(renderer.screen.queryByRole("textbox", { name: "Credential reference" }), null);

    await chooseSource(
      "Auth reference follow source ID",
      authSourceProfile.id,
      "Follow auth references",
      "profile.authReferences.follow",
    );
    let profile = catalog.resolve(clientId, workProfile.id);
    assert.equal(
      profile.sections.authReferences.values["credentialReference"],
      "configured-credential",
    );
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      authSourceProfile.id,
    );
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.revision,
      authSourceProfile.revision,
    );
    assert.equal(profile.sections.appearance.values["theme"], "light");
    let frame = renderer.screen.captureText();
    assert.ok(frame.includes(`Auth references: follow ${authSourceProfile.id}`), frame);
    assertVisibleProvenance(
      frame,
      "Credential reference source",
      profile.sections.authReferences.provenance["/credentialReference"],
    );
    assert.ok(!frame.includes("configured-credential"), frame);
    assert.ok(!frame.includes("configured-model"), frame);

    await chooseSource(
      "Appearance follow source ID",
      appearanceSourceProfile.id,
      "Follow appearance source",
      "profile.appearance.follow",
    );
    profile = catalog.resolve(clientId, workProfile.id);
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    assert.equal(
      profile.sections.appearance.provenance["/theme"]?.profileId,
      appearanceSourceProfile.id,
    );
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      authSourceProfile.id,
    );

    const saved = catalog.saveDraft(clientId, workProfile.id);
    assert.equal(saved.status, "saved");
    const authSourceDraft = catalog.openDraft(sourceClientId, authSourceProfile.id);
    catalog.updateDraft(sourceClientId, authSourceProfile.id, {
      ...authSourceDraft.sections,
      authReferences: {
        local: {
          credentialReference: "configured-credential",
          modelReference: "configured-model",
        },
      },
    });
    const updatedAuthSource = catalog.saveDraft(sourceClientId, authSourceProfile.id);
    assert.equal(updatedAuthSource.status, "saved");
    if (updatedAuthSource.status !== "saved") throw new Error("auth source save failed");
    authSourceProfile = updatedAuthSource.profile;
    const currentSourceRevision = catalog.resolve(clientId, workProfile.id).sections.authReferences
      .provenance["/credentialReference"]?.revision;
    assert.notEqual(currentSourceRevision, initialAuthSourceRevision);
    assert.equal(currentSourceRevision, authSourceProfile.revision);
    editor.updateSelectedProfile({
      id: workProfile.id,
      label: workProfile.displayName,
    });
    await editor.source.whenIdle();
    await renderer.screen.waitFor(
      () => !/Updating whole profile draft/u.test(renderer.screen.captureText()),
    );
    await show("models");
    frame = renderer.screen.captureText();
    assertVisibleProvenance(
      frame,
      "Credential reference source",
      catalog.resolve(clientId, workProfile.id).sections.authReferences.provenance[
        "/credentialReference"
      ],
    );
    assert.ok(frame.includes(`Auth references: follow ${authSourceProfile.id}`), frame);
    await show("appearance");
    assert.equal(
      renderer.screen.getByRole("radio", { name: "Synthryn Dark" }).node?.state.checked,
      true,
    );
    await show("models");

    const appearanceBeforeFreeze = catalog.getDraft(clientId, workProfile.id)?.sections.appearance;
    const freeze = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Freeze auth references" }),
    );
    assertAction(freeze, "profile.authReferences.freeze");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const frozenDraft = catalog.getDraft(clientId, workProfile.id);
    assert.equal(frozenDraft?.sections.authReferences?.source?.kind, "snapshot");
    assert.deepEqual(frozenDraft?.sections.appearance, appearanceBeforeFreeze);
    profile = catalog.resolve(clientId, workProfile.id);
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      authSourceProfile.id,
    );
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.revision,
      currentSourceRevision,
    );

    const detach = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Detach auth references" }),
    );
    assertAction(detach, "profile.authReferences.detach");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const detachedDraft = catalog.getDraft(clientId, workProfile.id);
    assert.equal(detachedDraft?.sections.authReferences?.source?.kind, "none");
    assert.deepEqual(
      { ...detachedDraft?.sections.authReferences?.local },
      { modelReference: "configured-model" },
    );
    assert.deepEqual(detachedDraft?.sections.appearance, appearanceBeforeFreeze);
    profile = catalog.resolve(clientId, workProfile.id);
    // Detaching keeps only local values; the built-in credential does not fill the gap.
    assert.equal(profile.sections.authReferences.values["credentialReference"], undefined);
    assert.equal(profile.sections.authReferences.values["modelReference"], "configured-model");
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    frame = renderer.screen.captureText();
    assert.ok(!frame.includes("configured-credential"), frame);
    assert.ok(!frame.includes("configured-model"), frame);

    const compactResize = await renderer.user.resize({ columns: 40, rows: 24 });
    assert.ok(compactResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 24);
    assertReachable("button", "Saved profiles", 40, 24);
    assertReachable("button", "Create profile", 40, 24);
    assertReachable("button", "Save ALL profile changes", 40, 24);
    assertReachable("button", "Discard ALL profile changes", 40, 24);
    assertReachable("button", "Save as copy", 40, 24);
    assertReachable("textbox", "New profile name", 40, 24);
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Appearance: dark"), frame);

    const openAuth = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", {
        name: "Show authentication controls",
      }),
    );
    assertAction(openAuth, "profile.section.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Auth"), frame);
    profile = catalog.resolve(clientId, workProfile.id);
    assert.equal(profile.sections.authReferences.provenance["/credentialReference"], undefined);
    assert.ok(showsPhrase(frame, "Credential reference source: unavailable"), frame);
    assert.ok(!frame.includes("Appearance: dark"), frame);
    assert.ok(!frame.includes("configured-credential"), frame);
    assert.ok(!frame.includes("configured-model"), frame);
    assertReachable("button", "Show model reference provenance", 40, 24);
    assertReachable("textbox", "Auth reference follow source ID", 40, 24);
    assertReachable("button", "Follow auth references", 40, 24);
    assertReachable("button", "Create profile", 40, 24);
    assertReachable("button", "Save ALL profile changes", 40, 24);
    assertReachable("button", "Discard ALL profile changes", 40, 24);
    assertReachable("button", "Save as copy", 40, 24);
    assertReachable("textbox", "New profile name", 40, 24);

    const showModelDetail = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", {
        name: "Show model reference provenance",
      }),
    );
    assertAction(showModelDetail, "profile.authReferences.detail.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assertVisibleProvenance(
      frame,
      "Model reference source",
      profile.sections.authReferences.provenance["/modelReference"],
    );
    assertReachable("button", "Show credential reference provenance", 40, 24);
    await chooseSource(
      "Auth reference follow source ID",
      authSourceProfile.id,
      "Follow auth references",
      "profile.authReferences.follow",
    );
    profile = catalog.resolve(clientId, workProfile.id);
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      authSourceProfile.id,
    );
    frame = renderer.screen.captureText();
    assertVisibleProvenance(
      frame,
      "Model reference source",
      profile.sections.authReferences.provenance["/modelReference"],
    );
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    const showCredentialDetail = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", {
        name: "Show credential reference provenance",
      }),
    );
    assertAction(showCredentialDetail, "profile.authReferences.detail.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assertVisibleProvenance(
      frame,
      "Credential reference source",
      profile.sections.authReferences.provenance["/credentialReference"],
    );
    assertCompactAuthControls(40, 24, "Show model reference provenance");

    // 99 columns is the widest stacked editor; 100 columns and up show the Settings shell.
    const compactWideResize = await renderer.user.resize({
      columns: 99,
      rows: 32,
    });
    assert.ok(compactWideResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 99);
    assert.equal(renderer.native.applied.rows, 32);
    frame = renderer.screen.captureText();
    assertVisibleProvenance(
      frame,
      "Credential reference source",
      profile.sections.authReferences.provenance["/credentialReference"],
    );
    assertCompactAuthControls(99, 32, "Show model reference provenance");
    const showModelAtShortWide = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", {
        name: "Show model reference provenance",
      }),
    );
    assertAction(showModelAtShortWide, "profile.authReferences.detail.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assertVisibleProvenance(
      frame,
      "Model reference source",
      profile.sections.authReferences.provenance["/modelReference"],
    );
    assertCompactAuthControls(99, 32, "Show credential reference provenance");

    const showAppearance = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Show appearance controls" }),
    );
    assertAction(showAppearance, "profile.section.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Appearance: dark"), frame);
    assert.ok(!frame.includes("Credential reference source"), frame);
    assert.equal(
      catalog.resolve(clientId, workProfile.id).sections.appearance.values["theme"],
      "dark",
    );
  } finally {
    assert.equal(renderer.dispose().ok, true);
    editor.dispose();
    catalog.discardDraft(clientId, workProfile.id);
    catalog.discardDraft(sourceClientId, authSourceProfile.id);
  }
});
