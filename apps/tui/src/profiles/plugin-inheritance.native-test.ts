import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import type {
  ProfileDefinition,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor, type ProfileEditorPeer } from "./editor.tsx";
await prepareReactSurfaces();

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

async function pluginCompletion<T>(promise: Promise<T>, phase: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Plugin constructor open missing: ${phase}`)),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createdProfile(
  result: ReturnType<ReturnType<typeof openPrivateProfileCatalog>["createProfile"]>,
): ProfileDefinition {
  if (result.status !== "created") throw new Error(result.error);
  return result.profile;
}

function plainJson(value: unknown): unknown {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("profile configuration is not JSON-compatible");
  return JSON.parse(json);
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

void test("plugin configuration inheritance uses saved profiles and preserves draft controls", async (context) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-editor-"));
  context.after(() => rmSync(temporary, { recursive: true, force: true }));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  const builtin: ResolutionInput["builtin"] = {
    revision: "private-runtime-v1",
    sections: {
      authReferences: {},
      appearance: { theme: "light" },
      permissionRequests: {},
      pluginConfiguration: {},
    },
  };
  const bindings = { credential: new Set<string>(), model: new Set<string>() };
  const catalog = openPrivateProfileCatalog({
    profiles: new Map(),
    schemas,
    builtin,
    bindings,
    stateDirectory,
    workspaceDirectory,
  });
  const sourceConfiguration = {
    "parent-workflow": { enabled: false, opaque: { options: ["saved source value"] } },
    "unavailable-parent": { revision: 8, flags: [false, "unavailable"] },
  };
  const localConfiguration = {
    "local-workflow": { enabled: true, retained: { nested: ["opaque local value"] } },
    "unavailable-local": { futureValue: [1, true, { retained: "unknown namespace" }] },
  };
  const sourceProfile = createdProfile(
    catalog.createProfile(randomUUID(), "Plugin source", {
      appearance: { local: { theme: "dark" } },
      pluginConfiguration: { local: sourceConfiguration },
    }),
  );
  const targetProfile = createdProfile(
    catalog.createProfile(randomUUID(), "Work", {
      appearance: { local: { theme: "light" } },
      pluginConfiguration: { local: localConfiguration },
    }),
  );
  assert.equal(sourceProfile.id.length, 36);
  assert.equal(targetProfile.id.length, 36);
  assert.ok(sourceProfile.revision.startsWith("saved:"));
  const clientId = "plugin-editor";
  const sourceWriterId = "plugin-source-writer";
  const catalogPeer = createProfileEditorPeer(catalog, clientId);
  const openProfileEditor = catalogPeer.openProfileEditor?.bind(catalogPeer);
  assert.ok(openProfileEditor);
  let initialRequest: ReturnType<typeof openProfileEditor> | undefined;
  let initialReply: unknown;
  let notifyInitialOpen: (() => void) | undefined;
  const initialEntered = new Promise<void>((resolve) => {
    notifyInitialOpen = resolve;
  });
  const peer: ProfileEditorPeer = {
    ...catalogPeer,
    openProfileEditor: (...args) => {
      const request = openProfileEditor(...args);
      if (!initialRequest) {
        assert.equal(args[0], targetProfile.id);
        initialRequest = request;
        notifyInitialOpen?.();
      }
      return request;
    },
    listProfiles: () =>
      catalog.listProfiles().map(({ id, displayName }) => ({ id, label: displayName })),
  };
  const editor = createProfileEditor(
    { id: targetProfile.id, label: targetProfile.displayName },
    peer,
    () => {},
  );
  const actions: Record<string, () => void | Promise<void>> = {};
  Object.assign(actions, {
    "profile.editor.open": (input?: UIActionContext) =>
      editor.actions["profile.editor.open"]?.(input),
    "profile.select.open": () => editor.openProfileOptions(),
    "profile.select.close": () => editor.closeProfileOptions(),
    "profile.section.toggle": () => editor.toggleCompactSection(),
    "profile.pluginConfiguration.section": () => editor.showPluginConfigurationControls(),
    "profile.pluginConfiguration.follow": () => editor.followPluginConfigurationSource(),
    "profile.pluginConfiguration.freeze": () => editor.freezePluginConfiguration(),
    "profile.pluginConfiguration.detach": () => editor.detachPluginConfiguration(),
    "profile.discard": () => editor.discard(),
    "profile.save": () => editor.save(),
  });
  let renderer: ReturnType<typeof testRender>;
  let lastReceipt: Parameters<typeof assertAction>[0] | undefined;
  let initialControl:
    | ReturnType<ReturnType<typeof testRender>["screen"]["queryByRole"]>
    | undefined;
  try {
    renderer = testRender(editor.source, {
      viewport: { columns: 100, rows: 40 },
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

  async function clickButton(name: string, commandId: string): Promise<void> {
    const action = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    lastReceipt = action;
    assertAction(action, commandId);
    await renderer.user.idle();
    await editor.source.whenIdle();
  }

  async function chooseSource(): Promise<void> {
    const input = renderer.screen.getByRole("textbox", {
      name: "Plugin configuration follow source ID",
    });
    const focused = await renderer.user.clickTarget(input);
    if (!focused.ok) throw new Error(focused.error.code);
    const filled = await renderer.user.fill(sourceProfile.id);
    if (!filled.ok) throw new Error(filled.error.code);
    await clickButton("Follow plugin configuration", "profile.pluginConfiguration.follow");
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 100);
    assert.equal(renderer.native.applied.rows, 40);
    await pluginCompletion(initialEntered, "target peer entry");
    assert.ok(initialRequest);
    const opened = await pluginCompletion(initialRequest, "actual guarded reply");
    initialReply = opened;
    assert.ok(
      "result" in opened && opened.result.status === "opened" && opened.result.editorState?.guard,
    );
    const activeGuard = catalog.getDraftGuard(clientId, targetProfile.id);
    assert.ok(activeGuard);
    assert.equal(activeGuard.profileId, targetProfile.id);
    await renderer.screen.waitFor(
      () =>
        editor.appearancePreview()?.profileId === targetProfile.id
          ? editor.appearancePreview()
          : null,
      { attempts: 100 },
    );
    await editor.source.whenIdle();
    await renderer.user.idle();
    initialControl = renderer.screen.getByRole("button", {
      name: "Show plugin configuration controls",
    });
    assert.equal(initialControl.node?.state.disabled, false);
    assertReachable("button", "Show plugin configuration controls", 100, 40);
    assert.ok(
      editor
        .getActionOrigins()
        .some(
          ({ commandId, nodeId }) =>
            commandId === "profile.pluginConfiguration.section" &&
            nodeId === initialControl?.nodeId,
        ),
    );
    await clickButton("Show plugin configuration controls", "profile.pluginConfiguration.section");
    for (const [role, name] of [
      ["textbox", "Plugin configuration follow source ID"],
      ["button", "Follow plugin configuration"],
      ["button", "No followed plugin configuration"],
      ["button", "Plugin configuration detached"],
      ["button", "Save ALL profile changes"],
      ["button", "Discard ALL profile changes"],
    ] as const)
      assertReachable(role, name, 100, 40);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Follow plugin configuration" }).node?.state
        .disabled,
      false,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "No followed plugin configuration" }).node?.state
        .disabled,
      true,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "Plugin configuration detached" }).node?.state
        .disabled,
      true,
    );

    await chooseSource();
    let profile = catalog.resolve(clientId, targetProfile.id);
    assert.deepEqual(plainJson(profile.sections.pluginConfiguration.values), {
      ...sourceConfiguration,
      ...localConfiguration,
    });
    const activeFreeze = renderer.screen.getByRole("button", {
      name: "Freeze plugin configuration",
    });
    const activeDetach = renderer.screen.getByRole("button", {
      name: "Detach plugin configuration",
    });
    assert.equal(activeFreeze.node?.state.disabled, false);
    assert.equal(activeDetach.node?.state.disabled, false);
    assert.equal(profile.sections.appearance.values["theme"], "light");
    const parentProvenance = profile.sections.pluginConfiguration.provenance["/parent-workflow"];
    assert.ok(parentProvenance);
    assert.equal(parentProvenance.profileId, sourceProfile.id);
    assert.equal(parentProvenance.revision, sourceProfile.revision);
    let frame = renderer.screen
      .captureText()
      .split("\n")
      .map((row) => row.trim())
      .join("");
    assert.ok(frame.includes(`parent-workflow: saved`), frame);
    assert.ok(frame.includes(sourceProfile.id), frame);
    assert.ok(frame.includes(sourceProfile.revision), frame);

    const beforeFreezeAppearance = catalog.getDraft(clientId, targetProfile.id)?.sections
      .appearance;
    await clickButton("Freeze plugin configuration", "profile.pluginConfiguration.freeze");
    const frozenDraft = catalog.getDraft(clientId, targetProfile.id);
    assert.equal(frozenDraft?.sections.pluginConfiguration?.source?.kind, "snapshot");
    assert.deepEqual(
      plainJson(frozenDraft?.sections.pluginConfiguration?.local),
      localConfiguration,
    );
    assert.deepEqual(frozenDraft?.sections.appearance, beforeFreezeAppearance);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Plugin configuration frozen" }).node?.state
        .disabled,
      true,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "Detach plugin configuration" }).node?.state
        .disabled,
      false,
    );

    const sourceDraft = catalog.openDraft(sourceWriterId, sourceProfile.id);
    const updatedSourceConfiguration = {
      ...sourceConfiguration,
      "parent-workflow": { enabled: true, opaque: { options: ["new source value"] } },
    };
    catalog.updateDraft(sourceWriterId, sourceProfile.id, {
      ...sourceDraft.sections,
      pluginConfiguration: { local: updatedSourceConfiguration },
    });
    assert.equal(catalog.saveDraft(sourceWriterId, sourceProfile.id).status, "saved");
    profile = catalog.resolve(clientId, targetProfile.id);
    assert.deepEqual(plainJson(profile.sections.pluginConfiguration.values), {
      ...sourceConfiguration,
      ...localConfiguration,
    });

    await clickButton("Detach plugin configuration", "profile.pluginConfiguration.detach");
    profile = catalog.resolve(clientId, targetProfile.id);
    assert.deepEqual(plainJson(profile.sections.pluginConfiguration.values), localConfiguration);
    assert.equal(profile.sections.appearance.values["theme"], "light");
    await clickButton("Discard ALL profile changes", "profile.discard");
    assert.equal(catalog.getDraft(clientId, targetProfile.id), undefined);
    assert.equal(catalog.getPluginConfigurationSourceKind(clientId, targetProfile.id), undefined);
    assert.deepEqual(
      plainJson(catalog.resolve(clientId, targetProfile.id).sections.pluginConfiguration.values),
      localConfiguration,
    );
    await clickButton("Open profile editor", "profile.editor.open");
    assert.equal(
      renderer.screen.getByRole("button", { name: "No followed plugin configuration" }).node?.state
        .disabled,
      true,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "Plugin configuration detached" }).node?.state
        .disabled,
      true,
    );

    await chooseSource();
    assert.equal(
      renderer.screen.getByRole("button", { name: "Freeze plugin configuration" }).node?.state
        .disabled,
      false,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "Detach plugin configuration" }).node?.state
        .disabled,
      false,
    );
    const saved = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assertAction(saved, "profile.save");
    await renderer.user.idle();
    await editor.source.whenIdle();
    const reopened = openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      builtin,
      bindings,
      stateDirectory,
      workspaceDirectory,
    });
    reopened.openDraft("reopened-plugin-profile", targetProfile.id);
    assert.equal(
      reopened.getPluginConfigurationFollowSourceId("reopened-plugin-profile", targetProfile.id),
      sourceProfile.id,
    );
    assert.deepEqual(
      plainJson(
        reopened.resolve("reopened-plugin-profile", targetProfile.id).sections.pluginConfiguration
          .values,
      ),
      { ...updatedSourceConfiguration, ...localConfiguration },
    );

    assert.equal(catalog.getDraft(clientId, targetProfile.id), undefined);
    await clickButton("Open profile editor", "profile.editor.open");
    await clickButton("Show appearance controls", "profile.section.toggle");
    const compactResize = await renderer.user.resize({ columns: 40, rows: 20 });
    assert.ok(compactResize.ok);
    await renderer.user.idle();
    await editor.source.whenIdle();
    assert.equal(renderer.native.applied.columns, 40);
    assert.equal(renderer.native.applied.rows, 20);
    await clickButton("Show plugin configuration controls", "profile.pluginConfiguration.section");
    frame = renderer.screen.captureText();
    assert.ok(frame.includes("Plugins"), frame);
    for (const [role, name] of [
      ["textbox", "Plugin configuration follow source ID"],
      ["button", "Follow plugin configuration"],
      ["button", "Freeze plugin configuration"],
      ["button", "Detach plugin configuration"],
      ["button", "Save ALL profile changes"],
      ["button", "Discard ALL profile changes"],
    ] as const)
      assertReachable(role, name, 40, 20);
  } catch (cause) {
    const diagnostic = JSON.stringify(
      {
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        initialReply,
        initialControl: initialControl
          ? {
              nodeId: initialControl.nodeId,
              bounds: initialControl.node?.bounds,
              state: initialControl.node?.state,
            }
          : null,
        lastReceipt,
        guard: catalog.getDraftGuard(clientId, targetProfile.id),
        frame: renderer.screen.captureText().slice(0, 6000),
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
      },
      (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
    );
    context.diagnostic(
      diagnostic.length > 14000 ? `${diagnostic.slice(0, 14000)} [truncated]` : diagnostic,
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    editor.dispose();
    catalog.discardDraft(clientId, targetProfile.id);
    catalog.discardDraft(sourceWriterId, sourceProfile.id);
  }
});
