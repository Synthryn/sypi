import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type {
  ProfileDefinition,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor } from "./editor.tsx";
import { baseCommandId } from "../../../../tests/helpers/action-spy.ts";
await prepareReactSurfaces();

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function plainJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function snapshot(profile: ProfileDefinition, profiles: readonly ProfileDefinition[]) {
  const snapshotFrame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: {
        runtimeId: "profile-rename-native-test",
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
    snapshotFrame,
    savedSidebar: { status: "unavailable", reason: "producer-unavailable" } as const,
    runtime: {
      connection: "connected" as const,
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

void test("profile rename stays temporary until Save", async (context) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-rename-native-"));
  context.after(() => rmSync(temporary, { recursive: true, force: true }));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });

  const catalogOptions = {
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
    bindings: { credential: new Set<string>(), model: new Set<string>() },
    stateDirectory,
    workspaceDirectory,
  };
  const catalog = openPrivateProfileCatalog(catalogOptions);
  const starterResult = catalog.createProfile(randomUUID(), "Starter");
  if (starterResult.status !== "created") throw new Error(starterResult.error);
  const profileId = randomUUID();
  const sections: ProfileDefinition["sections"] = {
    appearance: { local: { theme: "dark" } },
    pluginConfiguration: { local: { "optional-workflow": { enabled: true, mode: "manual" } } },
  };
  const workResult = catalog.createProfile(profileId, "Work", sections);
  if (workResult.status !== "created") throw new Error(workResult.error);
  const editorClient = "profile-rename-editor";
  const profileCommandIds = new Map<string, string>();
  const actions: Record<string, () => void | Promise<void>> = {};
  let editor: ReturnType<typeof createProfileEditor>;
  for (const profile of catalog.listProfiles()) {
    const commandId = `profile.select.${randomUUID()}`;
    profileCommandIds.set(profile.id, commandId);
    actions[commandId] = () => editor.selectProfile(profile.id);
  }
  const peer = {
    ...createProfileEditorPeer(catalog, editorClient),
    listProfiles: () =>
      catalog.listProfiles().map(({ id, displayName }) => ({ id, label: displayName })),
    profileCommandId: (id: string) => profileCommandIds.get(id) ?? `profile.select.missing.${id}`,
    async selectProfile(id: string) {
      const entry = catalog.loadProfile(id);
      if (entry?.status !== "available") throw new Error("selected profile is unavailable");
      catalog.openDraft(editorClient, id);
      return snapshot(entry.definition, catalog.listProfiles());
    },
  };
  editor = createProfileEditor({ id: starterResult.profile.id, label: "Starter" }, peer, () => {});
  Object.assign(actions, {
    "profile.select.open": () => editor.openProfileOptions(),
    "profile.select.close": () => editor.closeProfileOptions(),
    "profile.section.toggle": () => editor.toggleCompactSection(),
    "profile.discard": () => editor.discard(),
    "profile.save": () => editor.save(),
    "profile.create": () => editor.create(),
    "profile.copy": () => editor.saveAsCopy(),
  });

  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = renderView(editor.source, {
      viewport: { columns: 40, rows: 20 },
      actions,
    });
  } catch (cause) {
    editor.dispose();
    throw cause;
  }

  function assertReachable(
    role: "button" | "textbox",
    name: string,
    columns: number,
    rows: number,
  ) {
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

  async function assertControls(columns: number, rows: number): Promise<void> {
    // The Settings shell spreads the controls over its General and Profiles sections.
    const shell = renderer.screen.queryByRole("button", { name: "Models & accounts" }) !== null;
    for (const [section, role, name] of [
      ["profiles", "textbox", "New profile name"],
      ["profiles", "button", "Saved profiles"],
      ["profiles", "button", "Save ALL profile changes"],
      ["profiles", "button", "Discard ALL profile changes"],
      ["profiles", "button", "Create profile"],
      ["profiles", "button", "Save as copy"],
      ["general", "textbox", "Profile name"],
    ] as const) {
      if (shell) {
        editor.showShellSection(section);
        await renderer.user.idle();
        await editor.source.whenIdle();
      }
      assertReachable(role, name, columns, rows);
    }
  }

  async function fill(name: string, value: string): Promise<void> {
    const target = await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name }));
    assert.ok(target.ok);
    const result = await renderer.user.fill(value);
    assert.ok(result.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
  }

  async function clickButton(name: string, commandId: string): Promise<void> {
    const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(result.ok);
    assert.equal(baseCommandId(result.value.command?.commandId), commandId);
    assert.equal(result.value.pointer?.activated, true);
    await renderer.user.idle();
    await editor.source.whenIdle();
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await assertControls(40, 20);
    await renderer.screen.waitForText(/Profile: Starter/u);

    await clickButton("Saved profiles", "profile.select.open");
    const chooseWork = await renderer.user.clickTarget(
      renderer.screen.getByRole("option", { name: "Work" }),
    );
    assert.ok(chooseWork.ok);
    assert.equal(
      baseCommandId(chooseWork.value.command?.commandId),
      profileCommandIds.get(profileId),
    );
    assert.equal(chooseWork.value.pointer?.activated, true);
    await renderer.user.idle();
    await editor.source.whenIdle();
    await renderer.screen.waitForText(/Profile: Work/u);

    const admitted = catalog.admit(editorClient, profileId);
    assert.equal(admitted.status, "admitted");
    if (admitted.status !== "admitted") throw new Error("profile could not be admitted");
    await fill("Profile name", "Temporary Work");
    assert.equal(catalog.getDraftName(editorClient, profileId), "Temporary Work");
    assert.equal(catalog.hasUnsavedChanges(editorClient, profileId), true);
    expectProfileName(catalog, profileId, "Work");
    assert.ok(renderer.screen.captureText().includes("Profile: Temporary Work"));

    await clickButton("Discard ALL profile changes", "profile.discard");
    await renderer.screen.waitForText(/Discarded ALL profile changes/u);
    assert.equal(catalog.getDraft(editorClient, profileId), undefined);
    assert.equal(catalog.getDraftName(editorClient, profileId), "Work");
    assert.equal(catalog.hasUnsavedChanges(editorClient, profileId), false);
    expectProfileName(catalog, profileId, "Work");
    assert.ok(renderer.screen.captureText().includes("Profile: Work"));
    await clickButton("Open profile editor", "profile.editor.open");
    assert.ok(catalog.getDraft(editorClient, profileId));

    const tallResize = await renderer.user.resize({ columns: 148, rows: 41 });
    assert.ok(tallResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    await assertControls(148, 41);

    await fill("Profile name", "");
    await renderer.screen.waitForText(/Profile name required/u);
    const guardBeforeRejectedSave = catalog.getDraftGuard(editorClient, profileId);
    assert.ok(guardBeforeRejectedSave);
    const invalidSave = renderer.screen.getByRole("button", { name: "Save ALL profile changes" });
    assert.equal(invalidSave.node?.state.disabled, true);
    const rejectedSave = await renderer.user.clickTarget(invalidSave);
    assert.ok(rejectedSave.ok);
    assert.equal(rejectedSave.value.command, null);
    // A disabled button is click-through: the press lands on its inert row, never on the button.
    assert.notEqual(rejectedSave.value.pointer?.targetId?.toString(), invalidSave.nodeId);
    assert.deepEqual(catalog.getDraftGuard(editorClient, profileId), guardBeforeRejectedSave);
    expectProfileName(catalog, profileId, "Work");

    await fill("Profile name", "Renamed Work");
    await clickButton("Save ALL profile changes", "profile.save");
    await renderer.screen.waitForText(/Saved/u);
    const listed = catalog.listProfiles().find(({ id }) => id === profileId);
    assert.equal(listed?.id, profileId);
    assert.equal(listed?.displayName, "Renamed Work");
    const saved = catalog.loadProfile(profileId);
    assert.equal(saved?.status, "available");
    if (saved?.status !== "available") throw new Error("saved profile is unavailable");
    assert.deepEqual(plainJson(saved.definition.sections), sections);
    assert.equal(admitted.snapshot.profile.sections.appearance.values["theme"], "dark");
    assert.deepEqual(
      plainJson(admitted.snapshot.profile.sections.pluginConfiguration.values["optional-workflow"]),
      { enabled: true, mode: "manual" },
    );

    const reopenedCatalog = openPrivateProfileCatalog(catalogOptions);
    const reopened = reopenedCatalog.loadProfile(profileId);
    assert.equal(reopened?.status, "available");
    if (reopened?.status !== "available") throw new Error("renamed profile did not survive reopen");
    assert.deepEqual(plainJson(reopened.definition), plainJson(saved.definition));
    assert.equal(
      reopenedCatalog.getDraftName("profile-rename-reopened", profileId),
      "Renamed Work",
    );
    reopenedCatalog.openDraft("profile-rename-reopened", profileId);
    assert.equal(
      reopenedCatalog.getDraftName("profile-rename-reopened", profileId),
      "Renamed Work",
    );
  } catch (cause) {
    context.diagnostic(
      JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: renderer.screen.captureText().slice(0, 4096),
        focus: renderer.screen.queryFocused(),
      }),
    );
    throw cause;
  } finally {
    renderer.dispose();
    editor.dispose();
  }
});

function expectProfileName(
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  profileId: string,
  displayName: string,
): void {
  const saved = catalog.loadProfile(profileId);
  assert.equal(saved?.status, "available");
  if (saved?.status !== "available") throw new Error("profile is unavailable");
  assert.equal(saved.definition.displayName, displayName);
}
