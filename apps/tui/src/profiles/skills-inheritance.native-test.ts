import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { UIActionContext } from "sytui";
import { testRender } from "@sytui/testing";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type { SectionSchemas } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor } from "./editor.tsx";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Required test capability unavailable");
  return value;
}

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

void test(
  "profile Skills inheritance controls preserve draft and admitted boundaries",
  { timeout: 15_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skills-inheritance-"));
    context.after(() => rmSync(temporary, { recursive: true, force: true }));
    const stateDirectory = join(temporary, "state"),
      workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const catalog = openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      stateDirectory,
      workspaceDirectory,
      builtin: {
        revision: "builtin-1",
        sections: {
          authReferences: {},
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set<string>(), model: new Set<string>() },
    });
    const parent = catalog.createProfile(randomUUID(), "Source", {
      skills: { local: { selectedSkillIds: ["alpha"] } },
    });
    const child = catalog.createProfile(randomUUID(), "Child", {
      instructions: { local: { text: "Keep instructions" } },
    });
    if (parent.status !== "created" || child.status !== "created")
      throw new Error("profiles unavailable");
    const clientId = "skills-editor";
    const peer = createProfileEditorPeer(catalog, clientId);
    const editor = createProfileEditor({ id: child.profile.id, label: "Child" }, peer, () => {});
    let pendingAction = Promise.resolve();
    const actions = new Proxy(editor.actions, {
      get(target, key) {
        const action = Reflect.get(target, key);
        if (typeof action !== "function") return action;
        return (input?: UIActionContext) => {
          pendingAction = Promise.resolve(Reflect.apply(action, target, [input]));
          return pendingAction;
        };
      },
    });
    const renderer = testRender(editor.source, {
      viewport: { columns: 120, rows: 100 },
      actions,
    });
    context.after(() => {
      renderer.dispose();
      editor.dispose();
    });
    async function idle() {
      await editor.source.whenIdle();
      await renderer.user.idle();
    }
    async function fill(name: string, value: string) {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name }))).ok,
      );
      assert.ok((await renderer.user.fill(value)).ok);
      await idle();
    }
    async function click(name: string) {
      pendingAction = Promise.resolve();
      const commands: Record<string, string> = {
        "Follow Skills source": "profile.skills.follow",
        "Clear local Skills selection": "profile.skills.clear",
        "Freeze followed Skills": "profile.skills.freeze",
        "Detach Skills source": "profile.skills.detach",
      };
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.ok(result.ok);
      assert.ok(commands[name]);
      assert.equal(result.value.command?.commandId, commands[name]);
      assert.equal(result.value.pointer?.activated, true);
      await pendingAction;
      await idle();
    }
    await idle();
    assert.equal(
      catalog.getDraft(clientId, child.profile.id)?.sections.skills?.local?.["selectedSkillIds"],
      undefined,
    );
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", {
            name: "Profile selected Skill IDs (JSON array)",
          }),
        )
      ).ok,
    );
    await idle();
    assert.equal(
      catalog.getDraft(clientId, child.profile.id)?.sections.skills?.local?.["selectedSkillIds"],
      undefined,
      "focusing effective Skills must not create a local selection override",
    );
    const other = catalog.createProfile(randomUUID(), "Other", {});
    if (other.status !== "created") throw new Error("other profile unavailable");
    for (const asynchronous of [false, true]) {
      if (asynchronous)
        peer.loadDraft = async (profileId) => {
          peer.openDraft(profileId);
          return peer.resolveDraft(profileId);
        };
      await fill("Profile selected Skill IDs (JSON array)", "invalid JSON");
      assert.match(renderer.screen.captureText(), /Skills update rejected/);
      editor.updateSelectedProfile({ id: other.profile.id, label: "Other" });
      await idle();
      await fill("Profile name", asynchronous ? "Other async" : "Other sync");
      await editor.save();
      await idle();
      assert.equal(peer.hasUnsavedChanges(other.profile.id), false);
      assert.equal(
        required(peer.getDraftName?.bind(peer))(other.profile.id),
        asynchronous ? "Other async" : "Other sync",
      );
      editor.updateSelectedProfile({ id: child.profile.id, label: "Child" });
      await idle();
    }
    Reflect.deleteProperty(peer, "loadDraft");
    await fill("Skills follow source ID", parent.profile.id);
    await click("Follow Skills source");
    assert.deepEqual(
      peer.resolveDraft(child.profile.id).sections.skills.values["selectedSkillIds"],
      ["alpha"],
    );
    assert.ok(renderer.screen.captureText().includes(parent.profile.id));
    const captured = peer.resolveDraft(child.profile.id);
    const rights = captured.sections.permissionRequests;
    await Promise.resolve(peer.setAppearanceTheme(child.profile.id, "dark"));
    await Promise.resolve(
      required(peer.setInstructionsText?.bind(peer))(child.profile.id, "Draft instructions"),
    );
    await Promise.resolve(
      required(peer.updateDraftName?.bind(peer))(child.profile.id, "Renamed child"),
    );
    await fill("Profile selected Skill IDs (JSON array)", '["beta"]');
    await click("Clear local Skills selection");
    assert.deepEqual(
      peer.resolveDraft(child.profile.id).sections.skills.values["selectedSkillIds"],
      ["alpha"],
    );
    await click("Freeze followed Skills");
    assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "snapshot");
    assert.equal(peer.resolveDraft(child.profile.id).sections.appearance.values["theme"], "dark");
    assert.equal(
      peer.resolveDraft(child.profile.id).sections.instructions.values["text"],
      "Draft instructions",
    );
    await editor.save();
    await idle();
    assert.equal(required(peer.getDraftName?.bind(peer))(child.profile.id), "Renamed child");
    assert.deepEqual(captured.sections.skills.values["selectedSkillIds"], ["alpha"]);
    assert.deepEqual(peer.resolveDraft(child.profile.id).sections.permissionRequests, rights);

    // A source edit affects live following, not the frozen Skills section or other drafts.
    const parentPeer = createProfileEditorPeer(catalog, "skills-source-editor");
    parentPeer.openDraft(parent.profile.id);
    await Promise.resolve(
      required(parentPeer.setSkillsSelection?.bind(parentPeer))(parent.profile.id, ["gamma"]),
    );
    assert.equal((await parentPeer.saveDraft(parent.profile.id)).status, "saved");
    assert.deepEqual(
      peer.resolveDraft(child.profile.id).sections.skills.values["selectedSkillIds"],
      ["alpha"],
    );
    await click("Detach Skills source");
    assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "none");
    await editor.discard();
    await idle();
    assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "snapshot");
    await fill("Skills follow source ID", child.profile.id);
    await click("Follow Skills source");
    assert.match(renderer.screen.captureText(), /cycle/i);
    await editor.discard();
    await idle();
    await fill("Skills follow source ID", parent.profile.id);
    await click("Follow Skills source");
    assert.deepEqual(
      peer.resolveDraft(child.profile.id).sections.skills.values["selectedSkillIds"],
      ["gamma"],
    );
    await click("Freeze followed Skills");
    assert.deepEqual(
      peer.resolveDraft(child.profile.id).sections.skills.values["selectedSkillIds"],
      ["gamma"],
    );
    await click("Detach Skills source");
    await fill("Skills follow source ID", parent.profile.id);
    await click("Follow Skills source");
    await editor.save();
    await idle();
    catalog.deleteProfile(parent.profile.id);
    const reused = catalog.createProfile(randomUUID(), "Source", {
      skills: { local: { selectedSkillIds: ["unrelated"] } },
    });
    assert.equal(reused.status, "created");
    const future = peer.resolveDraft(child.profile.id);
    assert.ok(future.warnings.some((warning) => warning.profileId === parent.profile.id));
    assert.notDeepEqual(future.sections.skills.values["selectedSkillIds"], ["unrelated"]);
    assert.equal(future.sections.instructions.values["text"], "Draft instructions");
    assert.deepEqual(captured.sections.skills.values["selectedSkillIds"], ["alpha"]);
    const legacy = catalog.createProfile(randomUUID(), "Legacy", {});
    if (legacy.status !== "created") throw new Error("legacy profile unavailable");
    const legacyPeer = createProfileEditorPeer(catalog, "legacy-skills-editor");
    const resolveLegacy = legacyPeer.resolveDraft.bind(legacyPeer);
    legacyPeer.resolveDraft = (profileId) => {
      const profile = structuredClone(resolveLegacy(profileId));
      Reflect.deleteProperty(profile.sections, "skills");
      return profile;
    };
    for (const capability of [
      "getSkillsSourceKind",
      "getSkillsFollowSourceId",
      "setSkillsSelection",
      "clearSkillsSelection",
      "setSkillsFollowSource",
      "freezeFollowedSkills",
      "detachSkillsSource",
    ])
      Reflect.deleteProperty(legacyPeer, capability);
    const legacyEditor = createProfileEditor(
      { id: legacy.profile.id, label: "Legacy" },
      legacyPeer,
      () => {},
    );
    const legacyRenderer = testRender(legacyEditor.source, {
      viewport: { columns: 120, rows: 100 },
      actions: legacyEditor.actions,
    });
    context.after(() => {
      legacyRenderer.dispose();
      legacyEditor.dispose();
    });
    await legacyEditor.source.whenIdle();
    await legacyRenderer.user.idle();
    assert.match(
      legacyRenderer.screen.captureText(),
      /Profile Skills controls unsupported by this peer/,
    );
    assert.ok(
      !legacyRenderer.screen.queryByRole("textbox", {
        name: "Profile selected Skill IDs (JSON array)",
      }),
    );
    assert.ok(
      (
        await legacyRenderer.user.clickTarget(
          legacyRenderer.screen.getByRole("textbox", { name: "Profile name" }),
        )
      ).ok,
    );
    assert.ok((await legacyRenderer.user.fill("Legacy renamed")).ok);
    await legacyEditor.source.whenIdle();
    await legacyRenderer.user.idle();
    await legacyEditor.save();
    assert.equal(
      required(legacyPeer.getDraftName?.bind(legacyPeer))(legacy.profile.id),
      "Legacy renamed",
    );
    assert.equal(legacyPeer.hasUnsavedChanges(legacy.profile.id), false);
  },
);

void test(
  "profile Skills failed sources and late editor results preserve unrelated drafts",
  { timeout: 15_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skills-fences-"));
    context.after(() => rmSync(temporary, { recursive: true, force: true }));
    const stateDirectory = join(temporary, "state"),
      workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const catalog = openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      stateDirectory,
      workspaceDirectory,
      builtin: {
        revision: "builtin-1",
        sections: {
          authReferences: {},
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set<string>(), model: new Set<string>() },
    });
    const parent = catalog.createProfile(randomUUID(), "Parent", {
      skills: { local: { selectedSkillIds: ["alpha"] } },
    });
    if (parent.status !== "created") throw new Error("parent unavailable");
    for (const boundary of ["disconnect", "dispose"] as const) {
      const baseline = createProfileEditorPeer(catalog, "baseline-" + boundary);
      baseline.openDraft(parent.profile.id);
      await Promise.resolve(
        required(baseline.setSkillsSelection?.bind(baseline))(parent.profile.id, ["alpha"]),
      );
      assert.equal((await baseline.saveDraft(parent.profile.id)).status, "saved");
      const child = catalog.createProfile(randomUUID(), boundary, {});
      if (child.status !== "created") throw new Error("child unavailable");
      const peer = createProfileEditorPeer(catalog, "skills-fences-" + boundary);
      let connected = true;
      const editor = createProfileEditor(
        { id: child.profile.id, label: boundary },
        peer,
        () => {},
        undefined,
        undefined,
        () => connected,
      );
      const renderer = testRender(editor.source, {
        viewport: { columns: 120, rows: 100 },
        actions: editor.actions,
      });
      context.after(() => {
        renderer.dispose();
        if (boundary !== "dispose") editor.dispose();
      });
      async function idle() {
        await editor.source.whenIdle();
        await renderer.user.idle();
      }
      async function fill(value: string) {
        assert.ok(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Skills follow source ID" }),
            )
          ).ok,
        );
        assert.ok((await renderer.user.fill(value)).ok);
        await idle();
      }
      await idle();
      await Promise.resolve(peer.setAppearanceTheme(child.profile.id, "dark"));
      await Promise.resolve(
        required(peer.setInstructionsText?.bind(peer))(child.profile.id, "Unrelated draft"),
      );
      await Promise.resolve(
        required(peer.updateDraftName?.bind(peer))(child.profile.id, "Unsaved name"),
      );
      const unrelated = () => {
        const draft = peer.resolveDraft(child.profile.id);
        assert.equal(draft.sections.appearance.values["theme"], "dark");
        assert.equal(draft.sections.instructions.values["text"], "Unrelated draft");
        assert.equal(required(peer.getDraftName?.bind(peer))(child.profile.id), "Unsaved name");
        assert.equal(peer.hasUnsavedChanges(child.profile.id), true);
      };
      await fill(randomUUID());
      await required(editor.actions["profile.skills.follow"])();
      await idle();
      assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "none");
      unrelated();
      await fill(parent.profile.id);
      await required(editor.actions["profile.skills.follow"])();
      await idle();
      assert.deepEqual(
        peer.resolveDraft(child.profile.id).sections.skills.values["selectedSkillIds"],
        ["alpha"],
      );
      unrelated();

      const sourcePeer = createProfileEditorPeer(catalog, "source-" + boundary);
      sourcePeer.openDraft(parent.profile.id);
      await Promise.resolve(
        required(sourcePeer.setSkillsSelection?.bind(sourcePeer))(parent.profile.id, [boundary]),
      );
      assert.equal((await sourcePeer.saveDraft(parent.profile.id)).status, "saved");
      await required(editor.actions["profile.skills.freeze"])();
      await idle();
      assert.match(renderer.screen.captureText(), /conflict/i);
      assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "follow");
      unrelated();

      let resolveEntered!: () => void, resolveRelease!: () => void;
      const entered = new Promise<void>((resolve) => {
          resolveEntered = resolve;
        }),
        release = new Promise<void>((resolve) => {
          resolveRelease = resolve;
        });
      const follow = required(peer.setSkillsFollowSource?.bind(peer));
      let publications = 0,
        lateReads = 0;
      const save = peer.saveDraft.bind(peer),
        resolve = peer.resolveDraft.bind(peer);
      peer.saveDraft = (profileId) => {
        publications++;
        return save(profileId);
      };
      peer.setSkillsFollowSource = async (profileId, sourceProfileId) => {
        const result = await follow(profileId, sourceProfileId);
        resolveEntered();
        await release;
        return result;
      };
      await fill(parent.profile.id);
      const pending = required(editor.actions["profile.skills.follow"])();
      await entered;
      peer.resolveDraft = (profileId) => {
        lateReads++;
        return resolve(profileId);
      };
      if (boundary === "disconnect") connected = false;
      else editor.dispose();
      resolveRelease();
      await pending;
      assert.equal(lateReads, 0, "late response must not refresh the obsolete editor");
      assert.equal(publications, 0, "source edits must never publish the shared draft");
      assert.equal(catalog.loadProfile(child.profile.id)?.status, "available");
      assert.equal(required(peer.getDraftName?.bind(peer))(child.profile.id), "Unsaved name");
    }
  },
);
