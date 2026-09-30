import assert from "node:assert/strict";
import test from "node:test";

import { ComponentTestRendererException, testRender } from "@sytui/testing";
import {
  ProfileDraftCatalog,
  type ProfileDraftSaveResult,
} from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditor, type ProfileEditorPeer } from "./editor.tsx";

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: {
    kind: "object",
    fields: { theme: { kind: "string", required: true } },
  },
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

function assertAction(
  result: Awaited<ReturnType<ReturnType<typeof testRender>["user"]["clickTarget"]>>,
  route: "keyboard" | "pointer",
  commandId: string,
): void {
  if (!result.ok)
    throw new Error(`${result.error.code}: ${result.error.cause?.message ?? "interaction failed"}`);
  assert.equal(result.value.route, route);
  assert.equal(result.value.command?.commandId, commandId);
  assert.equal(
    route === "pointer" ? result.value.pointer?.activated : result.value.keyboard?.handled,
    true,
  );
}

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
  let delayedDelivery: Promise<void> | undefined;
  const peer: ProfileEditorPeer = {
    openDraft: (profileId) => {
      catalog.openDraft(editorClient, profileId);
    },
    resolveDraft: (profileId) => catalog.resolve(editorClient, profileId),
    setAppearanceTheme: (profileId, value) => updateTheme(catalog, editorClient, profileId, value),
    discardDraft: (profileId) => catalog.discardDraft(editorClient, profileId),
    saveDraft(profileId) {
      const result = catalog.saveDraft(editorClient, profileId);
      if (!delayNextSave) return result;
      delayNextSave = false;
      const response = deferred<ProfileDraftSaveResult>();
      const delivered = deferred<void>();
      delayedDelivery = delivered.promise;
      releaseDelayedSave = () => {
        response.resolve(result);
        delivered.resolve();
      };
      return response.promise;
    },
  };
  const editor = createProfileEditor({ id: "profile-work", label: "Work" }, peer);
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
    context.diagnostic(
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
      renderer.screen.getByRole("button", { name: "Save" }),
    );
    assertAction(conflictSave, "pointer", "profile.save");
    await renderer.screen.waitForText(/Save conflict/u);
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Save conflict"));
    assert.equal(theme(catalog, editorClient, "profile-work"), "dark");

    delayNextSave = true;
    const lateConflictSave = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save" }),
    );
    assertAction(lateConflictSave, "pointer", "profile.save");
    editor.updateSelectedProfile({ id: "profile-personal", label: "Personal" });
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
      renderer.screen.getByRole("button", { name: "Save" }),
    );
    assertAction(personalSave, "pointer", "profile.save");
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.ok(renderer.screen.captureText().includes("Saved"), renderer.screen.captureText());
    assert.equal(theme(catalog, "observer", "profile-personal"), "dark");

    assert.ok(releaseDelayedSave);
    assert.ok(delayedDelivery);
    releaseDelayedSave();
    await delayedDelivery;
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
      renderer.screen.getByRole("button", { name: "Discard" }),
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
      renderer.screen.getByRole("button", { name: "Discard" }),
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
    context.diagnostic(
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          switch: renderer.screen.queryByRole("switch", { name: "Dark appearance" }),
          layout: renderer.output.rendered.layout,
          hitRegions: renderer.output.rendered.hitRegions,
          nativeGeometry: renderer.native.applied.geometry ?? renderer.native.geometry ?? null,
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
