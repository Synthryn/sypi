import assert from "node:assert/strict";
import test from "node:test";

import { testRender } from "@sytui/testing";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  FieldProvenance,
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor } from "./editor.tsx";

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", required: true, binding: "credential" },
      modelReference: { kind: "string", required: true, binding: "model" },
    },
  },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function available(
  id: string,
  displayName: string,
  revision: string,
  sections: ProfileDefinition["sections"],
): ProfileEntry {
  return { status: "available", definition: { id, displayName, revision, sections } };
}

function assertAction(
  action: Awaited<ReturnType<ReturnType<typeof testRender>["user"]["clickTarget"]>>,
  commandId: string,
): void {
  if (!action.ok)
    throw new Error(`${action.error.code}: ${action.error.cause?.message ?? "failed"}`);
  assert.equal(action.value.route, "pointer");
  assert.equal(action.value.command?.commandId, commandId);
  assert.equal(action.value.pointer?.activated, true);
}

function assertCompactProvenance(
  frame: string,
  label: string,
  source: FieldProvenance | undefined,
): void {
  assert.ok(source, `${label} provenance is unavailable`);
  const heading = `${label}: ${source.kind}`;
  const identity = `${source.profileId ?? "configured"} @ ${source.revision}`;
  const headingIndex = frame.indexOf(heading);
  const identityIndex = frame.indexOf(identity, headingIndex + heading.length);
  assert.ok(headingIndex >= 0, frame);
  assert.ok(identityIndex > headingIndex, frame);
  assert.ok(frame.slice(headingIndex, identityIndex).includes("\n"), frame);
}

void test("profile auth inheritance controls keep independent section sources", async () => {
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          authReferences: { local: { modelReference: "configured-model" } },
        }),
      ],
      [
        "auth-base",
        available("auth-base", "Authentication source", "auth-base-1", {
          authReferences: {
            local: {
              credentialReference: "configured-credential",
              modelReference: "configured-model",
            },
          },
          appearance: { local: { theme: "light" } },
        }),
      ],
      [
        "appearance-base",
        available("appearance-base", "Appearance source", "appearance-base-1", {
          appearance: { local: { theme: "dark" } },
        }),
      ],
    ]),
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
  });
  const clientId = "auth-editor";
  const sourceClientId = "auth-source-editor";
  const editor = createProfileEditor(
    { id: "profile-work", label: "Work" },
    createProfileEditorPeer(catalog, clientId),
    () => {},
  );
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(editor.source, {
      viewport: { columns: 100, rows: 40 },
      actions: {
        "profile.section.toggle": () => editor.toggleCompactSection(),
        "profile.authReferences.follow": () => editor.followAuthReferencesSource(),
        "profile.authReferences.freeze": () => editor.freezeAuthReferences(),
        "profile.authReferences.detach": () => editor.detachAuthReferences(),
        "profile.appearance.follow": () => editor.followAppearanceSource(),
      },
    });
  } catch (cause) {
    editor.dispose();
    throw cause;
  }

  async function chooseSource(
    label: string,
    sourceProfileId: string,
    buttonName: string,
    commandId: string,
  ): Promise<void> {
    const input = renderer.screen.getByRole("textbox", { name: label });
    const focused = await renderer.user.clickTarget(input);
    if (!focused.ok) throw new Error(focused.error.code);
    const filled = await renderer.user.fill(sourceProfileId);
    if (!filled.ok) throw new Error(filled.error.code);
    const action = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: buttonName }),
    );
    assertAction(action, commandId);
    await renderer.user.idle();
    await editor.source.whenIdle();
  }

  function assertCompactReachable(role: "button" | "textbox", name: string): void {
    const bounds = renderer.screen.getByRole(role, { name }).node?.bounds;
    assert.ok(bounds, `${name} has no native accessible bounds at 40x20`);
    assert.ok(
      bounds.column >= 0 &&
        bounds.row >= 0 &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.column + bounds.width <= 40 &&
        bounds.row + bounds.height <= 20,
      `${name} is outside the 40x20 viewport`,
    );
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 40);

    const initial = renderer.screen.captureText();
    assert.ok(initial.includes("Auth references: local / configured"), initial);
    assert.ok(
      initial.includes("Credential reference source: builtin configured @ configured-1"),
      initial,
    );
    assert.ok(!initial.includes("configured-credential"), initial);
    assert.ok(!initial.includes("configured-model"), initial);
    assert.equal(renderer.screen.queryByRole("textbox", { name: "Credential reference" }), null);

    await chooseSource(
      "Auth reference follow source ID",
      "auth-base",
      "Follow auth references",
      "profile.authReferences.follow",
    );
    let profile = catalog.resolve(clientId, "profile-work");
    assert.equal(
      profile.sections.authReferences.values["credentialReference"],
      "configured-credential",
    );
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      "auth-base",
    );
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.revision,
      "auth-base-1",
    );
    assert.equal(profile.sections.appearance.values["theme"], "light");
    let frame = renderer.screen.captureText();
    assert.ok(frame.includes("Auth references: follow auth-base"), frame);
    assert.ok(frame.includes("Credential reference source: saved auth-base @ auth-base-1"), frame);
    assert.ok(!frame.includes("configured-credential"), frame);
    assert.ok(!frame.includes("configured-model"), frame);

    await chooseSource(
      "Appearance follow source ID",
      "appearance-base",
      "Follow appearance source",
      "profile.appearance.follow",
    );
    profile = catalog.resolve(clientId, "profile-work");
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    assert.equal(profile.sections.appearance.provenance["/theme"]?.profileId, "appearance-base");
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      "auth-base",
    );

    const saved = catalog.saveDraft(clientId, "profile-work");
    assert.equal(saved.status, "saved");
    const authSourceDraft = catalog.openDraft(sourceClientId, "auth-base");
    catalog.updateDraft(sourceClientId, "auth-base", {
      ...authSourceDraft.sections,
      authReferences: {
        local: {
          credentialReference: "configured-credential",
          modelReference: "configured-model",
        },
      },
    });
    assert.equal(catalog.saveDraft(sourceClientId, "auth-base").status, "saved");
    const currentSourceRevision = catalog.resolve(clientId, "profile-work").sections.authReferences
      .provenance["/credentialReference"]?.revision;
    assert.notEqual(currentSourceRevision, "auth-base-1");
    editor.updateSelectedProfile({ id: "profile-work", label: "Work" });
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assert.ok(
      frame.includes(`Credential reference source: saved auth-base @ ${currentSourceRevision}`),
      frame,
    );
    assert.ok(frame.includes("Auth references: follow auth-base"), frame);
    assert.ok(frame.includes("Appearance: dark"), frame);

    const appearanceBeforeFreeze = catalog.getDraft(clientId, "profile-work")?.sections.appearance;
    const freeze = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Freeze auth references" }),
    );
    assertAction(freeze, "profile.authReferences.freeze");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const frozenDraft = catalog.getDraft(clientId, "profile-work");
    assert.equal(frozenDraft?.sections.authReferences?.source?.kind, "snapshot");
    assert.deepEqual(frozenDraft?.sections.appearance, appearanceBeforeFreeze);
    profile = catalog.resolve(clientId, "profile-work");
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      "auth-base",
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
    const detachedDraft = catalog.getDraft(clientId, "profile-work");
    assert.equal(detachedDraft?.sections.authReferences?.source?.kind, "none");
    assert.deepEqual(
      { ...detachedDraft?.sections.authReferences?.local },
      { modelReference: "configured-model" },
    );
    assert.deepEqual(detachedDraft?.sections.appearance, appearanceBeforeFreeze);
    profile = catalog.resolve(clientId, "profile-work");
    assert.equal(
      profile.sections.authReferences.values["credentialReference"],
      "configured-credential",
    );
    assert.equal(profile.sections.authReferences.values["modelReference"], "configured-model");
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    frame = renderer.screen.captureText();
    assert.ok(!frame.includes("configured-credential"), frame);
    assert.ok(!frame.includes("configured-model"), frame);

    const compactResize = await renderer.user.resize({ columns: 40, rows: 20 });
    assert.ok(compactResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 20);
    assertCompactReachable("button", "Create profile");
    assertCompactReachable("button", "Save");
    assertCompactReachable("button", "Discard");
    assertCompactReachable("button", "Save as copy");
    assertCompactReachable("textbox", "New profile name");
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Appearance: dark"), frame);

    const openAuth = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Show authentication controls" }),
    );
    assertAction(openAuth, "profile.section.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Auth: local / configured"), frame);
    profile = catalog.resolve(clientId, "profile-work");
    assertCompactProvenance(
      frame,
      "Credential reference source",
      profile.sections.authReferences.provenance["/credentialReference"],
    );
    assertCompactProvenance(
      frame,
      "Model reference source",
      profile.sections.authReferences.provenance["/modelReference"],
    );
    assert.ok(!frame.includes("Appearance: dark"), frame);
    assert.ok(!frame.includes("configured-credential"), frame);
    assert.ok(!frame.includes("configured-model"), frame);
    assertCompactReachable("textbox", "Auth reference follow source ID");
    assertCompactReachable("button", "Follow auth references");
    assertCompactReachable("button", "Create profile");
    assertCompactReachable("button", "Save");
    assertCompactReachable("button", "Discard");
    assertCompactReachable("button", "Save as copy");
    assertCompactReachable("textbox", "New profile name");
    await chooseSource(
      "Auth reference follow source ID",
      "auth-base",
      "Follow auth references",
      "profile.authReferences.follow",
    );
    profile = catalog.resolve(clientId, "profile-work");
    assert.equal(
      profile.sections.authReferences.provenance["/credentialReference"]?.profileId,
      "auth-base",
    );
    frame = renderer.screen.captureText();
    assertCompactProvenance(
      frame,
      "Credential reference source",
      profile.sections.authReferences.provenance["/credentialReference"],
    );
    assertCompactProvenance(
      frame,
      "Model reference source",
      profile.sections.authReferences.provenance["/modelReference"],
    );
    assert.equal(profile.sections.appearance.values["theme"], "dark");
    assertCompactReachable("button", "Freeze auth references");
    assertCompactReachable("button", "Detach auth references");

    const showAppearance = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Show appearance controls" }),
    );
    assertAction(showAppearance, "profile.section.toggle");
    await renderer.user.idle();
    await editor.source.whenIdle();
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Appearance: dark"), frame);
    assert.equal(
      catalog.resolve(clientId, "profile-work").sections.appearance.values["theme"],
      "dark",
    );
  } finally {
    assert.equal(renderer.dispose().ok, true);
    editor.dispose();
    catalog.discardDraft(clientId, "profile-work");
    catalog.discardDraft(sourceClientId, "auth-base");
  }
});
