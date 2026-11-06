import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  baseCommandId,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type { SectionSchemas } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "./catalog-peer.ts";
import { createProfileEditor } from "./editor.tsx";
await prepareReactSurfaces();

const noop = () => {};

async function skillsCompletion<T>(promise: Promise<T>, phase: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Skills open completion missing: ${phase}`)),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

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
  { timeout: 150_000 },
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
    const openProfileEditor = required(peer.openProfileEditor?.bind(peer));
    let asynchronousOpen = false;
    let asynchronousOpenCalls = 0;
    const configuredOpen: typeof openProfileEditor = async (...args) => {
      if (asynchronousOpen) {
        await Promise.resolve();
        asynchronousOpenCalls++;
      }
      return openProfileEditor(...args);
    };
    const openRequests = new Map<string, ReturnType<typeof openProfileEditor>[]>();
    const openListeners = new Set<() => void>();
    const openOutcomes: Array<{
      profileId: string;
      completion: string;
      result?: unknown;
      error?: string;
    }> = [];
    const openObservers: Promise<void>[] = [];
    function observeOpen(profileId: string, request: ReturnType<typeof openProfileEditor>) {
      const requests = openRequests.get(profileId) ?? [];
      requests.push(request);
      openRequests.set(profileId, requests);
      const outcome: (typeof openOutcomes)[number] = { profileId, completion: "pending" };
      openOutcomes.push(outcome);
      openObservers.push(
        request.then(
          (result) => {
            outcome.completion = "fulfilled";
            outcome.result = result;
            return undefined;
          },
          (cause: unknown) => {
            outcome.completion = "rejected";
            outcome.error =
              cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
          },
        ),
      );
      const listeners = Array.from(openListeners);
      for (const listener of listeners) listener();
      return request;
    }
    peer.openProfileEditor = (...args) => observeOpen(args[0], configuredOpen(...args));
    const editor = createProfileEditor({ id: child.profile.id, label: "Child" }, peer, () => {});
    let pendingAction = Promise.resolve();
    const { renderer, registry } = renderViewSpied(
      editor.source,
      { viewport: { columns: 120, rows: 100 } },
      (_commandId, handler) => (input) => {
        pendingAction = Promise.resolve(handler(input));
        return pendingAction;
      },
    );
    context.after(async () => {
      try {
        await skillsCompletion(Promise.all(openObservers), "observer cleanup");
      } finally {
        openListeners.clear();
        renderer.dispose();
        editor.dispose();
      }
    });
    async function idle() {
      await editor.source.whenIdle();
      await renderer.user.idle();
    }
    async function opened(profileId: string, index: number, owner = editor, surface = renderer) {
      let check: (() => void) | undefined;
      try {
        await skillsCompletion(
          new Promise<void>((resolve) => {
            check = () => {
              if (openRequests.get(profileId)?.[index]) resolve();
            };
            openListeners.add(check);
            check();
          }),
          `entry ${profileId}/${index}`,
        );
      } finally {
        if (check) openListeners.delete(check);
      }
      const request = required(openRequests.get(profileId)?.[index]);
      const reply = await skillsCompletion(request, `reply ${profileId}/${index}`);
      assert.ok(
        "result" in reply && reply.result.status === "opened" && reply.result.editorState?.guard,
      );
      await surface.screen.waitFor(
        () =>
          owner.appearancePreview()?.profileId === profileId ? owner.appearancePreview() : null,
        { attempts: 100 },
      );
      await owner.source.whenIdle();
      await surface.user.idle();
    }
    /** The Settings shell shows one section at a time: Skills live in Tools, the name in General. */
    async function show(name: string) {
      const id = /skill/i.test(name) ? "tools" : "general";
      await mountedAction(registry, `profile.shell.nav.${id}`)();
      await idle();
    }
    async function fill(name: string, value: string) {
      await show(name);
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name }))).ok,
      );
      assert.ok((await renderer.user.fill(value)).ok);
      await idle();
    }
    async function click(name: string) {
      pendingAction = Promise.resolve();
      await show(name);
      const commands: Record<string, string> = {
        "Open profile editor": "profile.editor.open",
        "Follow Skills source": "profile.skills.follow",
        "Clear local Skills selection": "profile.skills.clear",
        "Freeze followed Skills": "profile.skills.freeze",
        "Detach Skills source": "profile.skills.detach",
      };
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.ok(result.ok);
      assert.ok(commands[name]);
      assert.equal(baseCommandId(result.value.command?.commandId), commands[name]);
      assert.equal(result.value.pointer?.activated, true);
      await pendingAction;
      await idle();
    }
    try {
      await opened(child.profile.id, 0);
      await idle();
      assert.equal(
        catalog.getDraft(clientId, child.profile.id)?.sections.skills?.local?.["selectedSkillIds"],
        undefined,
      );
      await show("Skills");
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
        asynchronousOpen = asynchronous;
        await fill("Profile selected Skill IDs (JSON array)", "invalid JSON");
        assert.match(renderer.screen.captureText(), /Skills update rejected/);
        const otherEntry = openRequests.get(other.profile.id)?.length ?? 0;
        editor.updateSelectedProfile({ id: other.profile.id, label: "Other" });
        await opened(other.profile.id, otherEntry);
        await idle();
        await fill("Profile name", asynchronous ? "Other async" : "Other sync");
        await editor.save();
        await idle();
        assert.equal(peer.hasUnsavedChanges(other.profile.id), false);
        assert.equal(
          required(peer.getDraftName?.bind(peer))(other.profile.id),
          asynchronous ? "Other async" : "Other sync",
        );
        const childEntry = openRequests.get(child.profile.id)?.length ?? 0;
        editor.updateSelectedProfile({ id: child.profile.id, label: "Child" });
        await opened(child.profile.id, childEntry);
        await idle();
      }
      assert.equal(asynchronousOpenCalls, 2);
      asynchronousOpen = false;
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
      assert.equal(catalog.getDraft(clientId, child.profile.id), undefined);
      await click("Open profile editor");
      await click("Detach Skills source");
      assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "none");
      await editor.discard();
      await idle();
      assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "snapshot");
      assert.equal(catalog.getDraft(clientId, child.profile.id), undefined);
      await click("Open profile editor");
      await fill("Skills follow source ID", child.profile.id);
      await click("Follow Skills source");
      assert.match(renderer.screen.captureText(), /cycle/i);
      await editor.discard();
      await idle();
      assert.equal(catalog.getDraft(clientId, child.profile.id), undefined);
      await click("Open profile editor");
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
      const legacyOpen = required(legacyPeer.openProfileEditor?.bind(legacyPeer));
      legacyPeer.openProfileEditor = (...args) => observeOpen(args[0], legacyOpen(...args));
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
      const { renderer: legacyRenderer, registry: legacyRegistry } = renderViewSpied(
        legacyEditor.source,
        { viewport: { columns: 120, rows: 100 } },
      );
      context.after(() => {
        legacyRenderer.dispose();
        legacyEditor.dispose();
      });
      await opened(legacy.profile.id, 0, legacyEditor, legacyRenderer);
      await legacyEditor.source.whenIdle();
      await legacyRenderer.user.idle();
      await mountedAction(legacyRegistry, "profile.shell.nav.tools")();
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
      await mountedAction(legacyRegistry, "profile.shell.nav.general")();
      await legacyRenderer.user.idle();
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
    } catch (cause) {
      const frame = renderer.screen.captureText();
      const diagnostic = JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        openOutcomes: openOutcomes.slice(-8),
        preview: editor.appearancePreview() ?? null,
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: frame.length > 6000 ? `${frame.slice(0, 6000)} [frame truncated]` : frame,
        focus: renderer.screen.queryFocused(),
      });
      context.diagnostic(
        diagnostic.length > 14000 ? `${diagnostic.slice(0, 14000)} [truncated]` : diagnostic,
      );
      throw cause;
    }
  },
);

void test(
  "profile Skills failed sources and late editor results preserve unrelated drafts",
  { timeout: 150_000 },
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
    function observeSaves(peer: ReturnType<typeof createProfileEditorPeer>) {
      let publications = 0;
      const save = peer.saveDraft.bind(peer);
      const guardedSave = required(peer.saveProfileEditor?.bind(peer));
      peer.saveDraft = (profileId) => {
        publications++;
        return save(profileId);
      };
      peer.saveProfileEditor = (...args) => {
        publications++;
        return guardedSave(...args);
      };
      return () => publications;
    }
    const healthy = catalog.createProfile(randomUUID(), "Healthy", {});
    if (healthy.status !== "created") throw new Error("healthy control unavailable");
    const healthyClient = "skills-fences-healthy";
    const healthyPeer = createProfileEditorPeer(catalog, healthyClient);
    const healthyPublications = observeSaves(healthyPeer);
    healthyPeer.openDraft(healthy.profile.id);
    await required(healthyPeer.updateDraftName?.bind(healthyPeer))(
      healthy.profile.id,
      "Healthy saved",
    );
    await healthyPeer.setAppearanceTheme(healthy.profile.id, "dark");
    const healthyEditor = createProfileEditor(
      { id: healthy.profile.id, label: "Healthy" },
      healthyPeer,
      () => {},
    );
    const healthyRenderer = renderView(healthyEditor.source, {
      viewport: { columns: 120, rows: 100 },
      actions: { "profile.save": () => healthyEditor.save() },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        let unsubscribe = noop;
        const deadline = setTimeout(() => {
          unsubscribe();
          reject(new Error("Healthy guarded-save control did not become ready"));
        }, 1_000);
        const observe = () => {
          if (!healthyEditor.appearancePreview()) return;
          clearTimeout(deadline);
          unsubscribe();
          resolve();
        };
        unsubscribe = healthyEditor.source.subscribe(observe);
        observe();
      });
      await healthyRenderer.user.idle();
      assert.equal(healthyPublications(), 0);
      assert.equal(catalog.loadProfile(healthy.profile.id)?.status, "available");
      assert.equal(catalog.getDraftName("healthy-observer", healthy.profile.id), "Healthy");
      const saved = await healthyRenderer.user.clickTarget(
        healthyRenderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
      );
      assert.ok(saved.ok);
      assert.equal(saved.value.handled, true);
      assert.equal(baseCommandId(saved.value.command?.commandId), "profile.save");
      assert.equal(
        healthyPublications(),
        1,
        "the same early observer must detect permitted guarded Save",
      );
      assert.equal(catalog.getDraftName("healthy-observer", healthy.profile.id), "Healthy saved");
      assert.equal(
        catalog.resolve("healthy-observer", healthy.profile.id).sections.appearance.values["theme"],
        "dark",
      );
      assert.equal(catalog.getDraft(healthyClient, healthy.profile.id), undefined);
    } finally {
      try {
        assert.equal(healthyRenderer.dispose().ok, true);
      } finally {
        healthyEditor.dispose();
      }
    }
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
      const publications = observeSaves(peer);
      let connected = true;
      const editor = createProfileEditor(
        { id: child.profile.id, label: boundary },
        peer,
        () => {},
        undefined,
        undefined,
        () => connected,
      );
      const { renderer, registry } = renderViewSpied(editor.source, {
        viewport: { columns: 120, rows: 100 },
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
        await mountedAction(registry, "profile.shell.nav.tools")();
        await idle();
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
      await mountedAction(registry, "profile.skills.follow")();
      await idle();
      assert.equal(required(peer.getSkillsSourceKind?.bind(peer))(child.profile.id), "none");
      unrelated();
      await fill(parent.profile.id);
      await mountedAction(registry, "profile.skills.follow")();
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
      await mountedAction(registry, "profile.skills.freeze")();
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
      let lateReads = 0;
      const resolve = peer.resolveDraft.bind(peer);
      peer.setSkillsFollowSource = async (profileId, sourceProfileId) => {
        const result = await follow(profileId, sourceProfileId);
        resolveEntered();
        await release;
        return result;
      };
      await fill(parent.profile.id);
      const pending = mountedAction(registry, "profile.skills.follow")();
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
      assert.equal(publications(), 0, "source edits must never publish the shared draft");
      assert.equal(catalog.loadProfile(child.profile.id)?.status, "available");
      assert.equal(required(peer.getDraftName?.bind(peer))(child.profile.id), "Unsaved name");
    }
  },
);
