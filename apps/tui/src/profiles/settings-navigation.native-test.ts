import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAppSource, type UIActionContext } from "sytui";
import { jsx } from "sytui/jsx-runtime";
import { Button, Text } from "sytui/ui";
import { testRender } from "@sytui/testing";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { createProfileEditor } from "./editor.tsx";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function paintedControl(
  renderer: ReturnType<typeof testRender>,
  name: string,
  paintedText = name === "MCP preferences" ? "MCP" : name,
): void {
  const bounds = renderer.screen.getByRole("button", { name }).node?.bounds;
  const frame = renderer.frame;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
  assert.ok(bounds.column >= 0 && bounds.row >= 0);
  assert.ok(bounds.column + bounds.width <= 80 && bounds.row + bounds.height <= 24);
  const text = frame.spans
    .filter((span) => {
      if (
        span.row < bounds.row ||
        span.row >= bounds.row + bounds.height ||
        span.startColumn < bounds.column ||
        span.startColumn + span.width > bounds.column + bounds.width
      )
        return false;
      for (let column = span.startColumn; column < span.startColumn + span.width; column++) {
        const cell = frame.cells[span.row * frame.columns + column];
        if (!cell || cell.kind === "empty" || cell.spanId !== span.id) return false;
      }
      return true;
    })
    .toSorted((a, b) => a.row - b.row || a.startColumn - b.startColumn)
    .map((span) => span.text)
    .join("");
  assert.ok(text.includes(paintedText), `Unpainted control: ${name}`);
}

void test("profile settings navigation preserves drafts across model and MCP preferences", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-settings-navigation-"));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(join(root, "state"), { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let providerRequests = 0;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
      provider: {
        label: "Synthetic",
        credentialReference: "credential-a",
        modelReference: "model-a",
        selection: { accountId: "account-a", apiKey: "synthetic-key", model: "model-a" },
        fetcher: async () => {
          providerRequests++;
          throw new Error("unexpected provider activation");
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const active = await peer.createProfile("Active");
    assert.equal(active.status, "created");
    if (active.status !== "created") throw new Error("active profile creation failed");
    const activeProfileId = active.profile.id;
    await peer.selectProfile(activeProfileId);
    const activeDraft = await peer.loadDraft(activeProfileId);
    const created = await peer.createProfile("Settings");
    assert.equal(created.status, "created");
    if (created.status !== "created") throw new Error("profile creation failed");
    const profileId = created.profile.id;
    assert.notEqual(profileId, activeProfileId);
    await peer.loadDraft(profileId);
    await peer.setInstructionsText(profileId, "Keep this instruction draft.");
    await peer.setAppearanceTheme(profileId, "light");
    const draftBefore = peer.resolveDraft(profileId);
    const server = {
      id: "inert",
      name: "Inert",
      enabled: true,
      transport: { kind: "stdio" as const, command: "/not-an-executable", argv: [] },
    };
    await peer.setMcpSettings(profileId, "global", 0, server);
    let owner = "runtime-a/history-a/session-a/execution-1/connected";
    let connected = true;
    let opens = 0;
    let modelReads = 0;
    let mcpReads = 0;
    let mutations = 0;
    let saves = 0;
    let copies = 0;
    let stops = 0;
    let themeWrites = 0;
    let holdOpen: ReturnType<typeof deferred> | undefined;
    let openStarted = deferred();
    let holdMutation: ReturnType<typeof deferred> | undefined;
    let holdRead: ReturnType<typeof deferred> | undefined;
    let mutationStarted = deferred();
    let mutationSettled = deferred();
    let readStarted = deferred();
    let loseResponse = false;
    const draftState = {
      unknownDrafts: new Set<string>(),
      pendingDrafts: new Set<string>(),
      onPendingSettled: () => mutationSettled.resolve(),
    };
    const profileLoads: ReturnType<typeof peer.loadDraft>[] = [];
    const modelRequests: ReturnType<typeof peer.listProviderBindings>[] = [];
    const mcpRequests: ReturnType<typeof peer.getMcpSettings>[] = [];
    const themeRequests: ReturnType<typeof peer.setAppearanceTheme>[] = [];
    const workspaceRequests: ReturnType<typeof peer.openWorkspace>[] = [];
    const editor = createProfileEditor(
      { id: profileId, label: "Settings" },
      {
        ...peer,
        loadDraft: (id) => {
          const request = peer.loadDraft(id);
          profileLoads.push(request);
          return request;
        },
        openWorkspace: () => {
          opens++;
          const gate = holdOpen;
          const request = (async () => {
            const snapshot = await peer.openWorkspace();
            openStarted.resolve();
            await gate?.promise;
            return snapshot;
          })();
          workspaceRequests.push(request);
          return request;
        },
        listProviderBindings: () => {
          modelReads++;
          const request = peer.listProviderBindings();
          modelRequests.push(request);
          return request;
        },
        getMcpSettings: (id) => {
          assert.equal(id, profileId);
          mcpReads++;
          const gate = holdRead;
          const request = (async () => {
            const result = await peer.getMcpSettings(id);
            await gate?.promise;
            return result;
          })();
          mcpRequests.push(request);
          readStarted.resolve();
          return request;
        },
        selectProviderBinding: async (...args) => {
          assert.equal(args[0], profileId);
          mutations++;
          const result = await peer.selectProviderBinding(...args);
          mutationStarted.resolve();
          await holdMutation?.promise;
          if (loseResponse) throw new Error("synthetic lost response");
          return result;
        },
        setMcpSettings: (...args) => {
          assert.equal(args[0], profileId);
          return peer.setMcpSettings(...args);
        },
        setAppearanceTheme: (...args) => {
          assert.equal(args[0], profileId);
          themeWrites++;
          const request = peer.setAppearanceTheme(...args);
          themeRequests.push(request);
          return request;
        },
        saveDraft: async (id) => {
          saves++;
          return peer.saveDraft(id);
        },
        saveDraftAsCopy: async (...args) => {
          copies++;
          return peer.saveDraftAsCopy(...args);
        },
      },
      () => {},
      undefined,
      undefined,
      () => connected,
      undefined,
      draftState,
      () =>
        jsx(Button, {
          label: "Stop current task",
          commandId: "workspace.stop",
          style: { layout: { height: { kind: "cells", value: 1 }, padding: 0 } },
          children: "Stop current task",
        }),
      () => owner,
    );
    type Action = (input?: UIActionContext) => void | Promise<void>;
    const observed = new Map<string, { action: Action; input: UIActionContext }>();
    const extra: Record<string, Action> = {
      "profile.save": () => editor.save(),
      "profile.copy": () => editor.saveAsCopy(),
      "profile.close.request": () => editor.requestClose(),
      "profile.close.save": () => editor.saveAndClose(),
      "workspace.stop": () => {
        stops++;
      },
      "profile.theme.toggle": () => editor.toggleTheme(),
    };
    const actions = new Proxy(extra, {
      get(target, key: string | symbol) {
        if (typeof key !== "string") return Reflect.get(target, key);
        const action = target[key] ?? editor.actions[key];
        if (!action) return undefined;
        return (input?: UIActionContext) => {
          if (input) observed.set(key, { action, input });
          return action(input);
        };
      },
      ownKeys: (target) => [...new Set([...Object.keys(target), ...Object.keys(editor.actions)])],
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    });
    let renderer: ReturnType<typeof testRender>;
    try {
      renderer = testRender(editor.source, { viewport: { columns: 80, rows: 24 }, actions });
    } catch (error) {
      editor.dispose();
      throw error;
    }
    function currentDialog(): "models" | "mcp" | undefined {
      if (renderer.screen.queryByRole("dialog", { name: "Model destinations" })) return "models";
      if (renderer.screen.queryByRole("dialog", { name: "MCP preferences" })) return "mcp";
      return undefined;
    }
    function assertInvoker(name: string): void {
      const nodeId = renderer.screen.getByRole("button", { name }).nodeId;
      assert.ok(nodeId);
      renderer.screen.assertFocus(nodeId);
    }
    async function settleRequest<T>(requests: readonly Promise<T>[], index: number): Promise<void> {
      const request = requests[index];
      assert.ok(request);
      await request;
      await renderer.user.idle();
    }
    async function click(name: string): Promise<void> {
      const openingIndex = workspaceRequests.length;
      paintedControl(renderer, name);
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        true,
      );
      if (name === "Models" || name === "MCP preferences")
        await settleRequest(workspaceRequests, openingIndex);
      await renderer.user.idle();
    }
    async function press(name: string): Promise<void> {
      const openingIndex = workspaceRequests.length;
      paintedControl(renderer, name);
      for (let index = 0; index < 32; index++) {
        if (renderer.screen.queryFocused() === renderer.screen.getByRole("button", { name }).nodeId)
          break;
        assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      }
      const nodeId = renderer.screen.getByRole("button", { name }).nodeId;
      assert.ok(nodeId);
      renderer.screen.assertFocus(nodeId);
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      if (name === "Models" || name === "MCP preferences")
        await settleRequest(workspaceRequests, openingIndex);
      await renderer.user.idle();
    }
    async function selectDestination(): Promise<void> {
      const reads: number = modelReads;
      const requestIndex = modelRequests.length;
      await click("Refresh configured destinations");
      await settleRequest(modelRequests, requestIndex);
      await renderer.screen.waitForText("Choose an existing configured destination");
      assert.equal(modelReads, reads + 1);
      const row = renderer.screen.getByRole("listitem", { name: /credential-a \/ model-a/u });
      assert.equal((await renderer.user.clickTarget(row)).ok, true);
      await renderer.screen.waitForText(/Configured destination highlighted/u);
    }
    async function readBackDraft(): Promise<void> {
      const requestIndex = profileLoads.length;
      await click("Read back draft");
      await settleRequest(profileLoads, requestIndex);
      await renderer.screen.waitForText(/Draft read back/u);
    }
    async function refreshMcp(route: (name: string) => Promise<void>): Promise<void> {
      const requestIndex = mcpRequests.length;
      await route("Refresh");
      await settleRequest(mcpRequests, requestIndex);
      await renderer.screen.waitForText(/Preferences loaded/u);
    }
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      const initialLoad = profileLoads[0];
      assert.ok(initialLoad);
      await initialLoad;
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Temporary preview · Save to publish/u);
      assert.equal(opens, 0);
      assert.equal(mcpReads, 0);
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("switch", { name: "Dark appearance" }),
          )
        ).ok,
        true,
      );
      await settleRequest(themeRequests, 0);
      assert.equal(themeWrites, 1);
      const background = observed.get("profile.theme.toggle");
      assert.ok(background);
      holdOpen = deferred();
      openStarted = deferred();
      const openingIndex = workspaceRequests.length;
      const opening = renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Models" }),
      );
      await openStarted.promise;
      const openingInput = observed.get("profile.settings.models");
      assert.ok(openingInput);
      const opensBeforeRefusal: number = opens;
      const whileOpening = editor.actions["profile.settings.models"];
      assert.ok(whileOpening);
      await whileOpening(openingInput.input);
      assert.equal(opens, opensBeforeRefusal);
      await background.action(background.input);
      assert.equal(themeWrites, 1);
      holdOpen.resolve();
      await settleRequest(workspaceRequests, openingIndex);
      assert.equal((await opening).ok, true);
      await renderer.user.idle();
      const whileOpen = editor.actions["profile.settings.models"];
      assert.ok(whileOpen);
      await whileOpen(openingInput.input);
      assert.equal(opens, opensBeforeRefusal);
      assert.equal(currentDialog(), "models");
      await background.action(background.input);
      assert.equal(themeWrites, 1);
      await click("Back to settings");
      assertInvoker("Models");
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("switch", { name: "Dark appearance" }),
          )
        ).ok,
        true,
      );
      await settleRequest(themeRequests, 1);
      assert.equal(themeWrites, 2);
      const appearanceBeforeNavigation = peer.resolveDraft(profileId).sections.appearance;
      holdOpen = undefined;
      for (const route of [click, press]) {
        const before: number = opens;
        await route("Models");
        assert.equal(currentDialog(), "models");
        assert.equal(opens, before + 1);
        await route("Back to settings");
        assert.equal(currentDialog(), undefined);
        assertInvoker("Models");
        const previousBack = observed.get("profile.settings.back");
        assert.ok(previousBack);
        await route("MCP preferences");
        const currentBack = editor.actions["profile.settings.back"];
        assert.ok(currentBack);
        await currentBack(previousBack.input);
        assert.equal(currentDialog(), "mcp");
        assert.notEqual(
          renderer.screen.getByRole("button", { name: "Back to settings" }).nodeId,
          previousBack.input.nodeId,
        );
        const reads: number = mcpReads;
        await refreshMcp(route);
        assert.equal(mcpReads, reads + 1);
        await route("Close");
        assert.equal(currentDialog(), undefined);
        assertInvoker("MCP preferences");
      }
      assert.equal(
        peer.resolveDraft(profileId).sections.instructions.values["text"],
        "Keep this instruction draft.",
      );
      assert.deepEqual(
        peer.resolveDraft(profileId).sections.appearance,
        appearanceBeforeNavigation,
      );
      assert.equal((await peer.openWorkspace()).runtime.profile.id, activeProfileId);

      await click("Models");
      await selectDestination();
      holdMutation = deferred();
      await click("Use destination in draft");
      await mutationStarted.promise;
      assert.equal(mutations, 1);
      assert.ok(draftState.pendingDrafts.has(profileId));
      await press("Stop current task");
      assert.equal(stops, 1);
      await click("Close");
      assert.equal(
        renderer.screen.getByRole("button", { name: "Save" }).node?.state.disabled,
        true,
      );
      await editor.save(); // Intentional held-publication refusal, not an enabled-control check.
      await editor.saveAsCopy();
      await editor.saveAndClose();
      assert.equal(saves + copies, 0);
      holdMutation.resolve();
      await mutationSettled.promise;
      // Closing did not cancel or replay the admitted write; its now-unknown result needs readback.
      assert.ok(draftState.unknownDrafts.has(profileId));
      await editor.save();
      assert.equal(saves, 0);
      await click("Models");
      await readBackDraft();
      await click("Close");
      await click("Save");
      assert.equal(saves, 1);

      // A response lost while visible also holds publication until an explicit readback.
      mutationStarted = deferred();
      mutationSettled = deferred();
      holdMutation = undefined;
      loseResponse = true;
      await click("Models");
      await selectDestination();
      await press("Use destination in draft");
      await mutationStarted.promise;
      await mutationSettled.promise;
      await renderer.screen.waitForText(/Destination update failed/u);
      await click("Close");
      await editor.saveAsCopy();
      assert.equal(copies, 0);
      await click("Models");
      await readBackDraft();
      await click("Close");
      assert.equal(mutations, 2);

      await click("MCP preferences");
      await refreshMcp(click);
      const retained = observed.get("mcp.refresh");
      assert.ok(retained);
      const oldControl = renderer.screen.getByRole("button", { name: "Refresh" }).nodeId;
      const retainedNavigation = [
        "profile.settings.models",
        "profile.settings.mcp",
        "profile.settings.back",
      ].map((key) => {
        const entry = observed.get(key);
        assert.ok(entry);
        return { key, ...entry };
      });
      owner = "runtime-b/history-b/session-b/execution-2/connected";
      const beforeReplacement: number = mcpReads;
      const opensBeforeReplacement: number = opens;
      for (const entry of retainedNavigation) {
        const result = entry.action(entry.input);
        const current = editor.actions[entry.key];
        assert.ok(current);
        const currentResult = current(entry.input);
        assert.equal(opens, opensBeforeReplacement); // Refusal is synchronous, before any await/render.
        await result;
        await currentResult;
      }
      await retained.action(retained.input); // Refuse even before the replacement is painted.
      assert.equal(mcpReads, beforeReplacement);
      editor.source.invalidate();
      await renderer.user.idle();
      await click("MCP preferences");
      for (const entry of retainedNavigation) {
        await entry.action(entry.input);
        const current = editor.actions[entry.key];
        assert.ok(current);
        await current(entry.input);
        assert.equal(currentDialog(), "mcp");
        assert.equal(opens, opensBeforeReplacement + 1);
      }
      assert.notEqual(renderer.screen.getByRole("button", { name: "Refresh" }).nodeId, oldControl);
      const currentRefresh = editor.actions["mcp.refresh"];
      assert.ok(currentRefresh);
      await currentRefresh(retained.input); // Current wrapper must also refuse A's input.
      assert.equal(mcpReads, beforeReplacement);
      await press("Back to settings");
      assertInvoker("MCP preferences");
      for (const retainedEntry of retainedNavigation.filter(
        (entry) => entry.key !== "profile.settings.back",
      )) {
        const current = editor.actions[retainedEntry.key];
        assert.ok(current);
        await current(retainedEntry.input);
        assert.equal(currentDialog(), undefined);
      }
      await press("Models");
      await click("Back to settings");
      assertInvoker("Models");
      await press("MCP preferences");
      await refreshMcp(press);
      assert.equal(mcpReads, beforeReplacement + 1);
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", { name: "inert: enabled · global" }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
      await click("Disable preference");
      readStarted = deferred();
      const saveReadIndex = mcpRequests.length;
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await readStarted.promise;
      await settleRequest(mcpRequests, saveReadIndex);
      await renderer.screen.waitForText(/Preference saved · no activation or grant/u);
      assert.ok(observed.has("mcp.save"));
      const changed = await peer.getMcpSettings(profileId);
      assert.equal(changed.servers["inert"]?.source, "project");
      assert.equal(changed.servers["inert"]?.definition.enabled, false);
      assert.deepEqual(changed.servers["inert"]?.definition.transport, server.transport);

      // A pending preferences read does not capture Escape or Stop, and cannot republish after Close.
      holdRead = deferred();
      readStarted = deferred();
      const heldReadIndex = mcpRequests.length;
      await click("Refresh");
      await readStarted.promise;
      await click("Stop current task");
      assert.equal(stops, 2);
      assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
      await renderer.user.idle();
      assert.equal(currentDialog(), undefined);
      assertInvoker("MCP preferences");
      holdRead.resolve();
      await settleRequest(mcpRequests, heldReadIndex);
      connected = false;
      editor.source.invalidate();
      await renderer.user.idle();
      assert.equal(currentDialog(), undefined);
      assert.deepEqual(await peer.getMcpSettings(profileId), changed);
      assert.equal(providerRequests, 0);
      assert.equal((await peer.openWorkspace()).runtime.profile.id, activeProfileId);
      assert.deepEqual((await peer.loadDraft(activeProfileId)).sections, activeDraft.sections);
      assert.equal(
        peer.resolveDraft(profileId).sections.instructions.values["text"],
        "Keep this instruction draft.",
      );
      assert.deepEqual(
        peer.resolveDraft(profileId).sections.appearance.values,
        draftBefore.sections.appearance.values,
      );
    } finally {
      holdMutation?.resolve();
      holdRead?.resolve();
      holdOpen?.resolve();
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        editor.dispose();
      }
    }
  } finally {
    try {
      await connection?.close();
    } finally {
      try {
        await application?.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

void test("profile editor action origins reject replaced owner and delete prompt inputs", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-profile-origins-"));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(join(root, "state"), { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
      provider: {
        label: "Synthetic",
        credentialReference: "credential-a",
        modelReference: "model-a",
        selection: { accountId: "account-a", apiKey: "synthetic-key", model: "model-a" },
        fetcher: async () => {
          throw new Error("unexpected provider activation");
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const a = await peer.createProfile("Origin A");
    const b = await peer.createProfile("Origin B");
    assert.equal(a.status, "created");
    assert.equal(b.status, "created");
    if (a.status !== "created" || b.status !== "created")
      throw new Error("profile creation failed");
    await peer.selectProfile(a.profile.id);
    for (const profile of [a.profile, b.profile]) {
      await peer.loadDraft(profile.id);
      await peer.setInstructionsText(profile.id, `Draft for ${profile.displayName}`);
    }
    let owner = "runtime/history/session/profiles/visible-1";
    let visible = true;
    let hostReady = false;
    let pauseDeleteDelivery = true;
    let pauseCloseDelivery = true;
    let closeReadStarted = deferred();
    let holdSave: ReturnType<typeof deferred> | undefined = deferred();
    let saveStarted = deferred();
    let loadStarted = deferred();
    const loads: ReturnType<typeof peer.loadDraft>[] = [];
    const saves: ReturnType<typeof peer.saveDraft>[] = [];
    const savedProfiles: string[] = [];
    const deletions: ReturnType<typeof peer.deleteProfile>[] = [];
    const deletedProfiles: string[] = [];
    const closeReads: Promise<ReturnType<typeof peer.hasUnsavedChanges>>[] = [];
    const editor = createProfileEditor(
      { id: a.profile.id, label: a.profile.displayName },
      {
        ...peer,
        loadDraft: (id) => {
          const request = peer.loadDraft(id);
          loads.push(request);
          loadStarted.resolve();
          return request;
        },
        saveDraft: (id) => {
          savedProfiles.push(id);
          const gate = holdSave;
          const request = (async () => {
            const result = await peer.saveDraft(id);
            saveStarted.resolve();
            await gate?.promise;
            return result;
          })();
          saves.push(request);
          return request;
        },
        deleteProfile: (id) => {
          deletedProfiles.push(id);
          const request = peer.deleteProfile(id);
          deletions.push(request);
          return request;
        },
        hasUnsavedChanges: (id) => {
          const request = peer.hasUnsavedChanges(id);
          closeReads.push(Promise.resolve(request));
          closeReadStarted.resolve();
          return request;
        },
      },
      () => {},
      undefined,
      undefined,
      () => true,
      undefined,
      undefined,
      undefined,
      () => {
        assert.equal(hostReady, true);
        return owner;
      },
    );
    hostReady = true;
    const commands: Record<string, () => void | Promise<void>> = {
      "profile.save": () => editor.save(),
      "profile.delete.request": () => editor.requestDelete(),
      "profile.delete.confirm": () => editor.confirmDelete(),
      "profile.delete.cancel": () => editor.cancelDelete(),
      "profile.delete.dismiss": () => editor.cancelDelete(),
      "profile.close.request": () => editor.requestClose(),
      "profile.close.save": () => editor.saveAndClose(),
      "profile.close.cancel": () => editor.cancelClose(),
      "profile.close.dismiss": () => editor.cancelClose(),
    };
    const inputs = new Map<string, UIActionContext>();
    const admissions: string[] = [];
    const actions: Record<string, (input?: UIActionContext) => void> = {};
    for (const [commandId, handler] of Object.entries(commands)) {
      actions[commandId] = (input) => {
        const origins = editor.getActionOrigins();
        if (
          !visible ||
          !input ||
          input.commandId !== commandId ||
          (input.inputRoute !== "pointer" && input.inputRoute !== "keyboard") ||
          !origins.some(
            (origin) => origin.commandId === commandId && origin.nodeId === input.nodeId,
          )
        )
          return;
        inputs.set(commandId, input);
        admissions.push(commandId);
        // Delay delivery of genuine A confirmation input, not the producer's mutation implementation.
        if (commandId === "profile.delete.confirm" && pauseDeleteDelivery) return;
        if (commandId === "profile.close.save" && pauseCloseDelivery) return;
        void handler();
      };
    }
    const source = createAppSource({
      initialState: null,
      render: (_state, context) =>
        visible
          ? editor.source.render(editor.source.getSnapshot(), context)
          : jsx(Text, { children: "Session" }),
    });
    const unsubscribe = editor.source.subscribe(() => source.invalidate());
    let renderer: ReturnType<typeof testRender>;
    try {
      renderer = testRender(source, { viewport: { columns: 80, rows: 24 }, actions });
    } catch (error) {
      unsubscribe();
      source.dispose();
      editor.dispose();
      throw error;
    }
    async function settle<T>(requests: readonly Promise<T>[], index: number): Promise<void> {
      const request = requests[index];
      assert.ok(request);
      await request;
      await renderer.user.idle();
    }
    async function click(name: string): Promise<void> {
      paintedControl(
        renderer,
        name,
        name === "Delete profile" ? "Delete" : name === "Close editor" ? "Close" : name,
      );
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        true,
      );
      await renderer.user.idle();
    }
    async function press(name: string): Promise<void> {
      paintedControl(renderer, name);
      for (let index = 0; index < 20; index++) {
        if (renderer.screen.queryFocused() === renderer.screen.getByRole("button", { name }).nodeId)
          break;
        assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      }
      const nodeId = renderer.screen.getByRole("button", { name }).nodeId;
      assert.ok(nodeId);
      renderer.screen.assertFocus(nodeId);
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await renderer.user.idle();
    }
    try {
      await settle(loads, 0);
      await click("Delete profile");
      await press("Confirm delete");
      const oldConfirm = inputs.get("profile.delete.confirm");
      const oldDelete = inputs.get("profile.delete.request");
      assert.ok(oldConfirm && oldDelete);
      assert.deepEqual(deletedProfiles, []);
      await click("Keep profile");
      await click("Delete profile");
      const reopenedConfirm = actions["profile.delete.confirm"];
      assert.ok(reopenedConfirm);
      const beforeReopenedConfirm = admissions.length;
      reopenedConfirm(oldConfirm);
      assert.equal(admissions.length, beforeReopenedConfirm);
      assert.deepEqual(deletedProfiles, []);
      assert.ok(renderer.screen.queryByRole("dialog", { name: "Delete profile" }));
      await click("Keep profile");
      await click("Save");
      await saveStarted.promise;
      const oldSave = inputs.get("profile.save");
      assert.ok(oldSave);
      const nextLoad = loads.length;
      editor.updateSelectedProfile({ id: b.profile.id, label: b.profile.displayName });
      const currentSave = actions["profile.save"];
      const currentDelete = actions["profile.delete.request"];
      const currentConfirm = actions["profile.delete.confirm"];
      assert.ok(currentSave && currentDelete && currentConfirm);
      const beforeReplacementInput = admissions.length;
      currentSave(oldSave);
      currentDelete(oldDelete);
      currentConfirm(oldConfirm);
      assert.equal(admissions.length, beforeReplacementInput);
      assert.deepEqual(savedProfiles, [a.profile.id]);
      assert.deepEqual(deletedProfiles, []);
      await settle(loads, nextLoad);
      holdSave.resolve();
      await settle(saves, 0);
      holdSave = undefined;
      assert.equal(
        peer.resolveDraft(a.profile.id).sections.instructions.values["text"],
        "Draft for Origin A",
      );
      assert.equal(
        peer.resolveDraft(b.profile.id).sections.instructions.values["text"],
        "Draft for Origin B",
      );
      saveStarted = deferred();
      loadStarted = deferred();
      const savedBLoad = loads.length;
      await press("Save");
      await saveStarted.promise;
      await loadStarted.promise;
      await settle(loads, savedBLoad);
      assert.deepEqual(savedProfiles, [a.profile.id, b.profile.id]);
      const savedBInput = inputs.get("profile.save");
      assert.ok(savedBInput);
      await peer.setInstructionsText(b.profile.id, "B draft survives hidden workspace");
      visible = false;
      owner = "runtime/history/session/profiles/hidden-2";
      currentSave(savedBInput);
      source.invalidate();
      await renderer.user.idle();
      visible = true;
      owner = "runtime/history/session/profiles/visible-3";
      currentSave(savedBInput);
      assert.deepEqual(savedProfiles, [a.profile.id, b.profile.id]);
      source.invalidate();
      await renderer.user.idle();
      const beforeRestoredInput = admissions.length;
      currentSave(savedBInput);
      assert.equal(admissions.length, beforeRestoredInput);
      assert.deepEqual(savedProfiles, [a.profile.id, b.profile.id]);
      saveStarted = deferred();
      loadStarted = deferred();
      const restoredLoad = loads.length;
      await click("Save");
      await saveStarted.promise;
      await loadStarted.promise;
      await settle(loads, restoredLoad);
      assert.deepEqual(savedProfiles, [a.profile.id, b.profile.id, b.profile.id]);
      assert.equal(
        peer.resolveDraft(b.profile.id).sections.instructions.values["text"],
        "B draft survives hidden workspace",
      );
      await peer.setInstructionsText(b.profile.id, "B unsaved close prompt draft");
      await click("Close editor");
      await closeReadStarted.promise;
      await settle(closeReads, 0);
      await press("Save and close");
      const oldCloseSave = inputs.get("profile.close.save");
      assert.ok(oldCloseSave);
      pauseCloseDelivery = false;
      await click("Cancel");
      closeReadStarted = deferred();
      await click("Close editor");
      await closeReadStarted.promise;
      await settle(closeReads, 1);
      const currentCloseSave = actions["profile.close.save"];
      assert.ok(currentCloseSave);
      const beforeReopenedClose = admissions.length;
      currentCloseSave(oldCloseSave);
      assert.equal(admissions.length, beforeReopenedClose);
      assert.deepEqual(savedProfiles, [a.profile.id, b.profile.id, b.profile.id]);
      assert.ok(renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }));
      await press("Cancel");
      const closeInvoker = renderer.screen.getByRole("button", { name: "Close editor" }).nodeId;
      assert.ok(closeInvoker);
      renderer.screen.assertFocus(closeInvoker);
      assert.equal(
        peer.resolveDraft(b.profile.id).sections.instructions.values["text"],
        "B unsaved close prompt draft",
      );
      await click("Delete profile");
      const beforeBConfirm = admissions.length;
      currentConfirm(oldConfirm);
      assert.equal(admissions.length, beforeBConfirm);
      assert.deepEqual(deletedProfiles, []);
      assert.ok(renderer.screen.queryByRole("dialog", { name: "Delete profile" }));
      pauseDeleteDelivery = false;
      await press("Confirm delete");
      await settle(deletions, 0);
      assert.deepEqual(deletedProfiles, [b.profile.id]);
      const workspace = await peer.openWorkspace();
      assert.equal(workspace.runtime.profile.id, a.profile.id);
      assert.ok(workspace.profiles.some((profile) => profile.id === a.profile.id));
      assert.equal(
        workspace.profiles.some((profile) => profile.id === b.profile.id),
        false,
      );
      assert.equal(
        (await peer.loadDraft(a.profile.id)).sections.instructions.values["text"],
        "Draft for Origin A",
      );
    } finally {
      holdSave?.resolve();
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        unsubscribe();
        source.dispose();
        editor.dispose();
      }
    }
  } finally {
    try {
      await connection?.close();
    } finally {
      try {
        await application?.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
