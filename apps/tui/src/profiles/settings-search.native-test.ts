import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openPrivateProfileCatalog } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type { SectionSchemas } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

import { createProfileEditorPeer } from "./catalog-peer.ts";
import { PROFILE_SETTING_DEFINITIONS } from "./setting-catalogue.ts";
import { createProfileEditor, type ProfileEditorPeer } from "./editor.tsx";
import { createClientWorkspace } from "../app/client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();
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

// The guarded draft opens over a promise chain that renderer idling does not drain.
async function untilProfileDraftOpen(renderer: ReturnType<typeof testRender>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (/Updating whole profile draft/u.test(renderer.screen.captureText())) {
    assert.ok(Date.now() < deadline, "profile draft did not open within 5000ms");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok((await renderer.user.idle()).ok);
  }
}

function assertSearchInvoker(renderer: ReturnType<typeof testRender>): string {
  const opener = renderer.screen.getByRole("button", { name: "Search profile settings" });
  assert.ok(opener.nodeId);
  const { interaction, native } = renderer.output;
  const target = interaction.targets.find((entry) => entry.nodeId.toString() === opener.nodeId);
  assert.equal(target?.visible, true);
  assert.equal(target?.focusable, true);
  assert.equal(target?.disabled, false);
  assert.ok(interaction.focusOrder.some((id) => id.toString() === opener.nodeId));
  const placement = native.geometry?.placements.find((entry) => entry.node === opener.nodeId);
  assert.ok(placement);
  assert.equal(placement.visible, true);
  assert.ok(placement.clippedRect);
  assert.ok(placement.clippedRect.width > 0 && placement.clippedRect.height > 0);
  const parentScope = interaction.focusScopes.find(
    (scope) => !scope.modal && scope.nodeIds.some((id) => id.toString() === opener.nodeId),
  );
  assert.ok(parentScope);
  if (renderer.screen.queryByRole("dialog", { name: "Search profile settings" })) {
    const modalScope = interaction.focusScopes.find((scope) => scope.modal);
    assert.equal(modalScope?.invokerId?.toString(), opener.nodeId);
    assert.equal(modalScope?.parentId, parentScope.id);
  }
  return opener.nodeId;
}

for (const viewport of [
  { columns: 40, rows: 32 },
  { columns: 50, rows: 50 },
]) {
  void test(
    `compact settings header keeps search close models and MCP reachable at ${viewport.columns}x${viewport.rows}`,
    { timeout: 60_000 },
    async (context) => {
      const profileId = "compact-header";
      const catalog = new ProfileDraftCatalog({
        profiles: new Map([
          [
            profileId,
            {
              status: "available" as const,
              definition: { id: profileId, displayName: "Compact", revision: "1", sections: {} },
            },
          ],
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
        bindings: { credential: new Set<string>(), model: new Set<string>() },
      });
      const base = createProfileEditorPeer(catalog, "compact-header-client");
      base.openDraft(profileId);
      await base.updateDraftName?.(profileId, "Draft compact");
      const snapshotFrame = new TextEncoder().encode(
        `${JSON.stringify({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity: {
            runtimeId: "header-runtime",
            historyId: "header-history",
            sessionId: "header-session",
          },
          cursor: "0",
          state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
          recent: [],
        })}\n`,
      );
      const replay = replayEventProjection(snapshotFrame, []);
      assert.equal(replay.status, "applied");
      if (replay.status !== "applied") throw new Error("invalid compact header fixture");
      const effects: string[] = [];
      const peer: ProfileEditorPeer = {
        ...base,
        async loadDraft(id) {
          base.openDraft(id);
          return base.resolveDraft(id);
        },
        async openWorkspace() {
          return {
            snapshotFrame,
            savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
            runtime: {
              connection: "connected",
              profile: { id: profileId, label: "Compact" },
              projection: replay.projection,
              transcript: [],
            },
            profiles: [{ id: profileId, label: "Compact", revision: "1" }],
            providerLabel: "Synthetic",
          };
        },
        async listProviderBindings() {
          return [
            {
              label: "Synthetic",
              credentialReference: "fixture-account",
              modelReference: "fixture-model",
            },
          ];
        },
        async selectProviderBinding() {
          effects.push("destination");
          throw new Error("header navigation must not change destination");
        },
        async listReportedModels() {
          effects.push("reported-models");
          throw new Error("header navigation must not request reported model identifiers");
        },
        async getMcpSettings(id) {
          assert.equal(id, profileId);
          return {
            revision: 0,
            servers: {
              inert: {
                definition: {
                  id: "inert",
                  name: "Inert",
                  enabled: false,
                  transport: { kind: "stdio", command: "/not-an-executable", argv: [] },
                },
                source: "global",
              },
            },
          };
        },
        async setMcpSettings() {
          effects.push("mcp-save");
          throw new Error("header navigation must not change preferences");
        },
        async clearMcpSettings() {
          effects.push("mcp-clear");
          throw new Error("header navigation must not clear preferences");
        },
        saveDraft() {
          effects.push("save");
          throw new Error("header navigation must not publish the draft");
        },
        discardDraft() {
          effects.push("discard");
          throw new Error("header navigation must not discard the draft");
        },
      };
      let closed = 0;
      const editor = createProfileEditor({ id: profileId, label: "Compact" }, peer, () => closed++);
      const extra: Record<string, (input?: UIActionContext) => void | Promise<void>> = {
        "profile.close.request": () => editor.requestClose(),
        "profile.close.cancel": () => editor.cancelClose(),
      };
      const actions = new Proxy(extra, {
        get: (target, key: string | symbol) =>
          typeof key === "string" ? (target[key] ?? editor.actions[key]) : Reflect.get(target, key),
        ownKeys: (target) => [...new Set([...Object.keys(target), ...Object.keys(editor.actions)])],
        getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
      });
      const renderer = testRender(editor.source, {
        viewport,
        actions,
      });
      context.after(() => {
        assert.ok(renderer.dispose().ok);
        editor.dispose();
      });
      async function idle() {
        await editor.source.whenIdle();
        assert.ok((await renderer.user.idle()).ok);
      }
      async function click(name: string) {
        assert.ok(
          (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        );
        await idle();
      }
      async function press(name: string) {
        const target = renderer.screen.getByRole("button", { name });
        const focusCount = renderer.output.interaction.focusOrder.length;
        for (
          let index = 0;
          index < focusCount && renderer.screen.queryFocused() !== target.nodeId;
          index++
        ) {
          assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          await idle();
        }
        assert.equal(renderer.screen.queryFocused(), target.nodeId);
        assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        await idle();
      }
      function assertHeader() {
        assertSearchInvoker(renderer);
        for (const name of [
          "Preview composed instructions",
          "Search profile settings",
          "Close editor",
          "Models",
          "MCP preferences",
        ]) {
          const nodeId = renderer.screen.getByRole("button", { name }).nodeId;
          const target = renderer.output.interaction.targets.find(
            (entry) => entry.nodeId.toString() === nodeId,
          );
          assert.ok(target?.visible && target.focusable && !target.disabled, name);
          assert.ok(
            renderer.output.interaction.focusOrder.some((id) => id.toString() === nodeId),
            name,
          );
          const placement = renderer.native.geometry?.placements.find(
            (entry) => entry.node === nodeId,
          );
          assert.ok(placement?.visible && placement.clippedRect, name);
          assert.ok(placement.clippedRect.width > 0 && placement.clippedRect.height > 0, name);
          assert.equal(placement.clippedRect.width, placement.rect.width, name);
          assert.equal(placement.clippedRect.height, placement.rect.height, name);
          assert.ok(
            placement.rect.column >= 0 &&
              placement.rect.column + placement.rect.width <= viewport.columns,
            name,
          );
          assert.ok(
            placement.rect.row >= 0 && placement.rect.row + placement.rect.height <= viewport.rows,
            name,
          );
        }
      }
      await idle();
      const draftBefore = plainJson(peer.resolveDraft(profileId));
      const savedBefore = plainJson(catalog.resolve("compact-saved-observer", profileId));
      assertHeader();
      const searchBounds = renderer.screen.getByRole("button", {
        name: "Search profile settings",
      }).node?.bounds;
      const mcpBounds = renderer.screen.getByRole("button", { name: "MCP preferences" }).node
        ?.bounds;
      assert.ok(searchBounds && mcpBounds);
      assert.ok(
        mcpBounds.row > searchBounds.row,
        "compact settings navigation occupies a second row",
      );
      context.diagnostic(JSON.stringify({ searchBounds, mcpBounds }));
      await press("Search profile settings");
      assertSearchInvoker(renderer);
      assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
      await idle();
      assertHeader();
      assert.equal(renderer.screen.queryFocused(), assertSearchInvoker(renderer));
      await click("Models");
      assert.ok(renderer.screen.queryByRole("dialog", { name: "Model destinations" }));
      await click("Refresh configured destinations");
      assert.ok(
        renderer.screen.getByRole("listitem", { name: /fixture-account \/ fixture-model/u }).nodeId,
      );
      await click("Back to settings");
      assertHeader();
      for (const open of [click, press]) {
        await open("MCP preferences");
        assert.ok(renderer.screen.queryByRole("dialog", { name: "MCP preferences" }));
        await click("Refresh");
        assert.ok(
          renderer.screen.getByRole("listitem", { name: /inert: disabled · global/u }).nodeId,
        );
        await click("Back to settings");
        assertHeader();
      }
      await click("Close editor");
      assert.ok(renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }));
      await click("Cancel");
      assertHeader();
      assert.equal(closed, 0);
      assert.deepEqual(effects, []);
      assert.equal(peer.getDraftName?.(profileId), "Draft compact");
      assert.deepEqual(plainJson(peer.resolveDraft(profileId)), draftBefore);
      assert.deepEqual(
        plainJson(catalog.resolve("compact-saved-observer", profileId)),
        savedBefore,
      );
    },
  );
}

void test(
  "settings search preserves pending appearance input and current task controls",
  { timeout: 60_000 },
  async (context) => {
    const identity = {
      runtimeId: "search-runtime",
      historyId: "search-history",
      sessionId: "search-session",
    };
    const execution = {
      profileId: "running",
      runId: "current-run",
      generation: "current-generation",
      configRevision: "current-revision",
    };
    const target = {
      identity,
      execution,
      submissionId: "current-submission",
      status: "active" as const,
    };
    function snapshot(cursor: string, active: boolean) {
      const frame = new TextEncoder().encode(
        `${JSON.stringify({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity,
          cursor,
          state: {
            submissions: active
              ? [
                  {
                    clientId: "private-user",
                    submissionId: target.submissionId,
                    disposition: "started",
                    execution,
                    terminal: null,
                  },
                ]
              : [],
            completedStreams: [],
            waitingApprovals: [],
            runtime: "active",
          },
          recent: [],
        })}\n`,
      );
      const replay = replayEventProjection(frame, []);
      if (replay.status !== "applied") throw new Error("invalid search task fixture");
      return {
        frame,
        runtime: {
          connection: "connected" as const,
          profile: { id: "search", label: "Historical settings" },
          projection: replay.projection,
          transcript: [
            {
              id: "retained-result",
              kind: "assistant" as const,
              status: "completed" as const,
              content: "Retained historical result",
            },
          ],
        },
      };
    }
    const catalog = new ProfileDraftCatalog({
      profiles: new Map(
        ["search", "running"].map((id) => [
          id,
          {
            status: "available" as const,
            definition: { id, displayName: id, revision: "1", sections: {} },
          },
        ]),
      ),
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
      bindings: { credential: new Set<string>(), model: new Set<string>() },
    });
    let previewAttempts = 0;
    const peer = {
      ...createProfileEditorPeer(catalog, "search-task-client"),
      async listReportedModels(): Promise<never> {
        throw new Error("settings search must not request reported models");
      },
      async setAppearanceSettings(): Promise<never> {
        previewAttempts++;
        throw new Error("search must not preview or publish the pending appearance input");
      },
    };
    const stops: unknown[][] = [];
    const initial = snapshot("0", true);
    const workspace = createClientWorkspace({
      initialSnapshot: initial.runtime,
      initialSnapshotFrame: initial.frame,
      initialStopTarget: target,
      profilePeer: peer,
      requestResync: (reason) => {
        throw new Error(`unexpected search resync: ${reason}`);
      },
      sendFrame: async () => {
        throw new Error("settings search must not submit work");
      },
      approvalPeer: {
        stopSession: async (...args) => {
          stops.push(args);
        },
        decideApproval: async () => {
          throw new Error("settings search must not decide approvals");
        },
      },
    });
    const renderer = testRender(workspace.source, {
      viewport: { columns: 100, rows: 32 },
      actions: workspace.actions,
    });
    context.after(() => {
      assert.ok(renderer.dispose().ok);
      workspace.source.dispose();
    });
    async function idle() {
      assert.ok((await renderer.user.idle()).ok);
    }
    async function click(name: string) {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        renderer.screen.captureText(),
      );
      await idle();
    }
    async function fill(name: string, value: string) {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name }))).ok,
      );
      assert.ok((await renderer.user.fill(value)).ok);
      await idle();
    }
    async function showColor(label: string, expected = "#123456") {
      await click("Search profile settings");
      await fill("Search fields", label);
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("listitem", { name: label })))
          .ok,
      );
      await idle();
      await click("Show section");
      assert.equal(previewAttempts, 0, "section selection must not attempt a preview");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        expected,
      );
    }
    await idle();
    await click("Profiles");
    await click("Edit optional appearance");
    await fill("Appearance color", "#123456");
    const before = plainJson(peer.resolveDraft("search"));
    const savedBefore = plainJson(catalog.resolve("search-saved-observer", "search"));
    await showColor("Appearance color indigo");
    // Showing another role edits that role; the indigo input waits, unpreviewed, for its return.
    await showColor("Appearance color canvas", "");
    assert.match(renderer.screen.captureText(), /Color canvas/u);
    await showColor("Appearance color indigo");
    assert.match(renderer.screen.captureText(), /Color indigo/u);
    await click("Search profile settings");
    assert.equal(
      renderer.screen.getByRole("button", { name: "Stop current task" }).node?.state.disabled,
      false,
    );
    await click("Close search");
    assert.deepEqual(stops, []);
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", { name: "Search profile settings" }).nodeId,
    );
    await click("Search profile settings");
    assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
    await idle();
    assert.deepEqual(stops, []);
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", { name: "Search profile settings" }).nodeId,
    );
    await click("Search profile settings");
    await click("Stop current task");
    assert.deepEqual(stops, [[identity, target.submissionId, execution]]);
    assert.match(renderer.screen.captureText(), /Stop pending/u);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Stop current task" }).node?.state.disabled,
      true,
    );
    await click("Stop current task");
    assert.equal(stops.length, 1);
    await click("Close search");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
      "#123456",
    );
    const settled = snapshot("1", false);
    workspace.updateSnapshot(settled.runtime, settled.frame, undefined, undefined);
    await idle();
    await click("Search profile settings");
    assert.equal(
      renderer.screen.getByRole("button", { name: "Stop current task" }).node?.state.disabled,
      true,
    );
    await click("Stop current task");
    assert.equal(stops.length, 1);
    await click("Close search");
    assert.deepEqual(plainJson(peer.resolveDraft("search")), before);
    assert.deepEqual(plainJson(catalog.resolve("search-saved-observer", "search")), savedBefore);
    assert.equal(previewAttempts, 0, "search and task controls must not attempt a preview");
    await click("Session");
    assert.match(renderer.screen.captureText(), /Retained historical result/u);
  },
);

void test(
  "user searches profile fields without changing drafts or provenance",
  { timeout: 120_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-settings-search-"));
    context.after(() => rmSync(temporary, { recursive: true, force: true }));
    const workspaceDirectory = join(temporary, "workspace");
    const stateDirectory = join(temporary, "state");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    mkdirSync(stateDirectory, { mode: 0o700 });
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
      appearance: { local: { theme: "dark" } },
    });
    assert.equal(parent.status, "created");
    if (parent.status !== "created") throw new Error("parent unavailable");
    const child = catalog.createProfile(randomUUID(), "Child", {
      appearance: {
        source: { kind: "follow", profileId: parent.profile.id, section: "appearance" },
      },
    });
    assert.equal(child.status, "created");
    if (child.status !== "created") throw new Error("child unavailable");
    const peer = createProfileEditorPeer(catalog, "settings-search-client");
    peer.openDraft(child.profile.id);
    await peer.updateDraftName?.(child.profile.id, "Draft child");
    assert.equal(peer.getDraftName?.(child.profile.id), "Draft child");
    let connected = true;
    const editor = createProfileEditor(
      { id: child.profile.id, label: "Child" },
      peer,
      () => {},
      undefined,
      undefined,
      () => connected,
    );
    const showInvocations: {
      commandId: string;
      nodeId: string;
      inputRoute: UIActionContext["inputRoute"];
    }[] = [];
    const observedActions = new Proxy(editor.actions, {
      get(target, key: string | symbol) {
        if (typeof key !== "string") return Reflect.get(target, key);
        const handler = target[key];
        if (key !== "profile.search.show" || typeof handler !== "function") return handler;
        return (input?: UIActionContext) => {
          if (input && showInvocations.length < 4) {
            showInvocations.push({
              commandId: input.commandId,
              nodeId: input.nodeId,
              inputRoute: input.inputRoute,
            });
          }
          return handler(input);
        };
      },
    });
    const renderer = testRender(editor.source, {
      viewport: { columns: 100, rows: 50 },
      actions: observedActions,
    });
    context.after(() => {
      assert.ok(renderer.dispose().ok);
      editor.dispose();
    });
    await editor.source.whenIdle();
    assert.ok((await renderer.user.idle()).ok);
    await untilProfileDraftOpen(renderer);
    const before = plainJson(peer.resolveDraft(child.profile.id));
    const savedBefore = plainJson(catalog.loadProfile(child.profile.id));
    async function click(name: string) {
      if (name === "Search profile settings") assertSearchInvoker(renderer);
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.ok(result.ok, renderer.screen.captureText());
      assert.ok((await renderer.user.idle()).ok);
      await editor.source.whenIdle();
      if (name === "Search profile settings" || name === "Close search") {
        assertSearchInvoker(renderer);
      }
    }
    async function query(value: string) {
      const target = renderer.screen.getByRole("textbox", { name: "Search fields" });
      const result = await renderer.user.clickTarget(target);
      assert.ok(
        result.ok,
        result.ok
          ? ""
          : JSON.stringify({
              code: result.error.code,
              operation: result.error.operation,
              expected: result.error.expected.slice(0, 4).map((entry) => entry.slice(0, 256)),
              received: result.error.received.slice(0, 4).map((entry) => entry.slice(0, 256)),
              remedy: result.error.remedy.slice(0, 512),
              target: { nodeId: target.nodeId, bounds: target.node?.bounds },
              latestAcknowledgement: renderer.native.acknowledgement,
              latestPaint: renderer.screen.captureText().slice(0, 5000),
            }).replace(
              /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu,
              "[profile-id]",
            ),
      );
      assert.ok((await renderer.user.fill(value)).ok);
      assert.ok((await renderer.user.idle()).ok);
    }
    async function selectWithKeyboard(name: string) {
      const target = renderer.screen.getByRole("listitem", { name });
      assert.ok(target.nodeId);
      for (let count = 0; count < 20 && renderer.screen.queryFocused() !== target.nodeId; count++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        assert.ok((await renderer.user.idle()).ok);
      }
      assert.equal(renderer.screen.queryFocused(), target.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
      assert.ok((await renderer.user.idle()).ok);
    }
    await click("Search profile settings");
    await query("Appearance color");
    await selectWithKeyboard("Appearance color canvas");
    assert.doesNotMatch(renderer.screen.captureText(), /Appearance color border/u);
    assert.ok((await renderer.user.keyboard({ key: "End" })).ok);
    assert.ok((await renderer.user.idle()).ok);
    const laterField = renderer.screen.getByRole("listitem", { name: "Appearance color border" });
    assert.ok((await renderer.user.clickTarget(laterField)).ok);
    assert.ok((await renderer.user.idle()).ok);
    assert.match(renderer.screen.captureText(), /Appearance color border: theme default/u);
    assert.deepEqual(plainJson(peer.resolveDraft(child.profile.id)), before);
    await query("Dark appearance");
    await selectWithKeyboard("Dark appearance");
    assert.match(renderer.screen.captureText(), /Dark appearance: dark/u);
    assert.ok(
      renderer.screen.captureText().includes(`Source: inherited from ${parent.profile.id}`),
    );
    assert.match(renderer.screen.captureText(), /Show section scrolls to the field/u);
    const showSection = renderer.screen.getByRole("button", { name: "Show section" });
    for (
      let count = 0;
      count < 20 && renderer.screen.queryFocused() !== showSection.nodeId;
      count++
    ) {
      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
      assert.ok((await renderer.user.idle()).ok);
    }
    assert.equal(renderer.screen.queryFocused(), showSection.nodeId);
    assertSearchInvoker(renderer);
    assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
    assert.ok((await renderer.user.idle()).ok);
    const focusedId = renderer.screen.queryFocused();
    const openerId = assertSearchInvoker(renderer);
    let focusDiagnostic: string | undefined;
    if (focusedId !== openerId) {
      const focused = renderer.accessibility.nodes.find((node) => node.id === focusedId);
      focusDiagnostic = JSON.stringify({
        modalPresent:
          renderer.screen.queryByRole("dialog", { name: "Search profile settings" }) !== null,
        focused: {
          nodeId: focusedId,
          role: focused?.role ?? null,
          name: focused?.name.slice(0, 128) ?? null,
        },
        showInvocations,
      });
    }
    assert.equal(focusedId, openerId, focusDiagnostic ?? "Show section must restore its invoker");
    assert.equal(
      renderer.screen.queryByRole("dialog", { name: "Search profile settings" }),
      null,
      "Show section closes search rather than opening a field editor",
    );
    assert.deepEqual(plainJson(peer.resolveDraft(child.profile.id)), before);
    assert.deepEqual(plainJson(catalog.loadProfile(child.profile.id)), savedBefore);
    await click("Search profile settings");
    await query("no such supported field");
    assert.match(renderer.screen.captureText(), /No matching profile fields/u);
    await query("Profile name");
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", { name: "Profile name" }),
        )
      ).ok,
    );
    assert.ok((await renderer.user.idle()).ok);
    assert.match(renderer.screen.captureText(), /Profile name: Draft child/u);
    assert.match(renderer.screen.captureText(), /effective name provenance unavailable/u);
    assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
    assert.ok((await renderer.user.idle()).ok);
    assert.equal(renderer.screen.queryFocused(), assertSearchInvoker(renderer));
    await click("Search profile settings");
    editor.updateSelectedProfile({ id: parent.profile.id, label: "Parent" });
    await editor.source.whenIdle();
    assert.ok((await renderer.user.idle()).ok);
    await untilProfileDraftOpen(renderer);
    await click("Search profile settings");
    await query("Dark appearance");
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", { name: "Dark appearance" }),
        )
      ).ok,
    );
    assert.ok((await renderer.user.idle()).ok);
    assert.match(renderer.screen.captureText(), /Dark appearance: dark/u);
    assert.match(renderer.screen.captureText(), /Source: temporary draft/u);
    await click("Close search");
    connected = false;
    editor.source.invalidate();
    await editor.source.whenIdle();
    assert.ok((await renderer.user.idle()).ok);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }).node?.state
        .disabled,
      true,
    );
    const save = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Save ALL profile changes" }),
    );
    assert.ok(save.ok);
    assert.equal(save.value.command, null);
    assert.equal(peer.getDraftName?.(child.profile.id), "Draft child");
    assert.equal(peer.hasUnsavedChanges(child.profile.id), true);
    assert.deepEqual(plainJson(peer.resolveDraft(child.profile.id)), before);
    assert.deepEqual(plainJson(catalog.loadProfile(child.profile.id)), savedBefore);
  },
);

void test(
  "settings search rejects stale section selections without changing drafts",
  { timeout: 60_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-settings-search-stale-"));
    context.after(() => rmSync(temporary, { recursive: true, force: true }));
    const workspaceDirectory = join(temporary, "workspace");
    const stateDirectory = join(temporary, "state");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    mkdirSync(stateDirectory, { mode: 0o700 });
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
    const created = catalog.createProfile(randomUUID(), "Search owner", {
      appearance: { local: { theme: "dark" } },
    });
    if (created.status !== "created") throw new Error("profile unavailable");
    const peer = createProfileEditorPeer(catalog, "settings-search-stale-client");
    peer.openDraft(created.profile.id);
    let owner = "owner-1";
    let connected = true;
    const editor = createProfileEditor(
      { id: created.profile.id, label: "Search owner" },
      peer,
      () => {},
      undefined,
      undefined,
      () => connected,
      undefined,
      undefined,
      undefined,
      () => owner,
    );
    let armedCommand: string | undefined;
    const delayedActions: {
      handler: (input?: UIActionContext) => void | Promise<void>;
      input: UIActionContext;
    }[] = [];
    const observedActions = new Proxy(editor.actions, {
      get(target, key: string | symbol) {
        if (typeof key !== "string") return Reflect.get(target, key);
        if (typeof target[key] !== "function") return target[key];
        return (input?: UIActionContext) => {
          const handler = target[key];
          if (!handler) return;
          if (armedCommand === key) {
            assert.ok(input, "delayed action must originate in native input");
            assert.equal(input.commandId, key);
            assert.equal(input.inputRoute, "pointer");
            delayedActions.push({ handler, input });
            armedCommand = undefined;
            return;
          }
          return handler(input);
        };
      },
    });
    const renderer = testRender(editor.source, {
      viewport: { columns: 40, rows: 32 },
      actions: observedActions,
    });
    context.after(() => {
      assert.ok(renderer.dispose().ok);
      editor.dispose();
    });
    async function idle() {
      await editor.source.whenIdle();
      assert.ok((await renderer.user.idle()).ok);
    }
    async function click(role: "button" | "listitem", name: string) {
      if (role === "button" && name === "Search profile settings") assertSearchInvoker(renderer);
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
        renderer.screen.captureText(),
      );
      await idle();
      if (role === "button" && (name === "Search profile settings" || name === "Close search")) {
        assertSearchInvoker(renderer);
      }
    }
    async function query(value: string) {
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Search fields" }),
          )
        ).ok,
      );
      assert.ok((await renderer.user.fill(value)).ok);
      await idle();
    }
    async function capture(commandId: string, role: "button" | "listitem", name: string) {
      assert.equal(armedCommand, undefined);
      assert.equal(delayedActions.length, 0);
      armedCommand = commandId;
      const gesture = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
      assert.ok(gesture.ok, renderer.screen.captureText());
      await idle();
      assert.equal(armedCommand, undefined, "native gesture must reach the armed action");
      const recorded = delayedActions.pop();
      assert.ok(recorded, "native action context must be recorded");
      let consumed = false;
      return async () => {
        assert.equal(consumed, false, "a delayed native observation is consumed once");
        consumed = true;
        await recorded.handler(recorded.input);
        await idle();
      };
    }
    await idle();
    const before = plainJson(peer.resolveDraft(created.profile.id));
    const savedBefore = plainJson(catalog.loadProfile(created.profile.id));
    await click("button", "Search profile settings");
    await query("Dark appearance");
    await click("listitem", "Dark appearance");
    const staleShow = await capture("profile.search.show", "button", "Show section");
    const staleSelect = await capture("profile.search.select.theme", "listitem", "Dark appearance");
    const queryInput = renderer.screen.getByRole("textbox", { name: "Search fields" });
    assert.ok((await renderer.user.clickTarget(queryInput)).ok);
    await idle();
    assert.equal(renderer.screen.queryFocused(), queryInput.nodeId);
    assert.ok((await renderer.user.keyboard({ key: "Home" })).ok);
    assert.ok((await renderer.user.keyboard({ key: "ArrowRight" })).ok);
    await idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Search fields" }).node?.value,
      "Dark appearance",
    );
    assert.match(renderer.screen.captureText(), /Dark appearance: dark/u);
    assert.match(renderer.screen.captureText(), /Source: temporary draft/u);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Show section" }).node?.state.disabled,
      false,
    );
    await query("Profile name");
    await staleShow();
    await staleSelect();
    assert.match(renderer.screen.captureText(), /Choose a field/u);
    await click("listitem", "Profile name");
    assert.match(renderer.screen.captureText(), /Profile name: Search owner/u);
    const staleClose = await capture("profile.search.close", "button", "Close search");
    owner = "owner-2";
    editor.source.invalidate();
    await idle();
    await click("button", "Search profile settings");
    await query("Dark appearance");
    await click("listitem", "Dark appearance");
    await staleClose();
    assert.match(renderer.screen.captureText(), /Show section scrolls to the field/u);
    const staleSessionShow = await capture("profile.search.show", "button", "Show section");
    await click("button", "Close search");
    await click("button", "Search profile settings");
    await query("Dark appearance");
    await click("listitem", "Dark appearance");
    await staleSessionShow();
    assert.match(renderer.screen.captureText(), /Show section scrolls to the field/u);
    assertSearchInvoker(renderer);
    await click("button", "Show section");
    assert.equal(renderer.screen.queryFocused(), assertSearchInvoker(renderer));
    assert.equal(
      renderer.screen.getByRole("switch", { name: "Dark appearance" }).node?.state.checked,
      true,
    );
    await click("button", "Search profile settings");
    const disconnectedClose = await capture("profile.search.close", "button", "Close search");
    connected = false;
    editor.source.invalidate();
    await idle();
    await disconnectedClose();
    connected = true;
    editor.source.invalidate();
    await idle();
    await click("button", "Search profile settings");
    assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
    await idle();
    assert.equal(renderer.screen.queryFocused(), assertSearchInvoker(renderer));
    assert.deepEqual(plainJson(peer.resolveDraft(created.profile.id)), before);
    assert.deepEqual(plainJson(catalog.loadProfile(created.profile.id)), savedBefore);
  },
);

async function familySearchFixture(
  context: { after: (cleanup: () => void) => void },
  viewport: { columns: number; rows: number },
  appearanceSettings = false,
) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-field-families-"));
  context.after(() => rmSync(temporary, { recursive: true, force: true }));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const catalog = openPrivateProfileCatalog({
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
    stateDirectory,
    workspaceDirectory,
    builtin: {
      revision: "builtin-families",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const parent = catalog.createProfile(randomUUID(), "Family parent", {
    appearance: {
      local: {
        theme: "dark",
        contextUsage: "hide",
        subscriptionUsage: "show",
        sidebar: {
          version: 1,
          modules: [
            {
              key: "core.runtime-context",
              visible: true,
              side: "right",
              position: 0,
              expanded: false,
            },
          ],
        },
      },
    },
    context: {
      local: {
        warningThreshold: 83,
        compaction: "ask",
        boundary: "next-run",
        method: "truncate",
        summaryPrompt: "Private summary text must not become a search preview",
      },
    },
    skills: { local: { selectedSkillIds: ["review"] } },
  });
  assert.equal(parent.status, "created");
  if (parent.status !== "created") throw new Error("family parent unavailable");
  const child = catalog.createProfile(randomUUID(), "Family child", {
    appearance: {
      source: { kind: "follow", profileId: parent.profile.id, section: "appearance" },
    },
    context: { source: { kind: "follow", profileId: parent.profile.id, section: "context" } },
    skills: { source: { kind: "follow", profileId: parent.profile.id, section: "skills" } },
  });
  assert.equal(child.status, "created");
  if (child.status !== "created") throw new Error("family child unavailable");
  const peer = createProfileEditorPeer(catalog, "family-search-user");
  peer.openDraft(child.profile.id);
  await peer.updateDraftName?.(child.profile.id, "Unsaved family name");
  const focusRequests: string[] = [];
  const editor = createProfileEditor(
    { id: child.profile.id, label: "Family child" },
    appearanceSettings
      ? {
          ...peer,
          // Renders the optional appearance controls; search never edits them.
          setAppearanceSettings: () => Promise.reject(new Error("search must not edit")),
        }
      : peer,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (nodeId) => focusRequests.push(nodeId),
  );
  const renderer = testRender(editor.source, {
    viewport,
    actions: editor.actions,
  });
  context.after(() => {
    assert.ok(renderer.dispose().ok);
    editor.dispose();
  });
  await waitForNativeWorkspace(
    editor,
    renderer,
    () => {
      const button = renderer.screen.queryByRole("button", { name: "Search profile settings" });
      return !!button?.node?.bounds && !button.node.state.disabled;
    },
    "searchable current profile",
  );
  const before = plainJson(peer.resolveDraft(child.profile.id));
  const savedBefore = plainJson(catalog.loadProfile(child.profile.id));
  const click = async (name: string) => {
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      renderer.screen.captureText(),
    );
    assert.ok((await renderer.user.idle()).ok);
  };
  const select = async (name: string, keyboard = false) => {
    await click("Search profile settings");
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Search fields" }),
        )
      ).ok,
    );
    assert.ok((await renderer.user.fill(name)).ok);
    assert.ok((await renderer.user.idle()).ok);
    const result = renderer.screen.getByRole("listitem", { name });
    if (keyboard) {
      assert.ok(result.nodeId);
      for (let step = 0; step < 20 && renderer.screen.queryFocused() !== result.nodeId; step++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        assert.ok((await renderer.user.idle()).ok);
      }
      renderer.screen.assertFocus(result.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
    } else assert.ok((await renderer.user.clickTarget(result)).ok);
    assert.ok((await renderer.user.idle()).ok);
  };
  return {
    catalog,
    parent,
    child,
    peer,
    editor,
    renderer,
    before,
    savedBefore,
    click,
    select,
    focusRequests,
  };
}

void test(
  "profile field search exposes Context Skills indicators and sidebar without changing inherited drafts",
  { timeout: 100_000 },
  async (context) => {
    const {
      catalog,
      parent,
      child,
      peer,

      renderer,
      before,
      savedBefore,
      click,
      select,
      focusRequests,
    } = await familySearchFixture(context, { columns: 80, rows: 40 });
    const inherited = () =>
      assert.ok(
        renderer.screen.captureText().includes(`Source: inherited from ${parent.profile.id}`),
        renderer.screen.captureText(),
      );
    await select("Context warning threshold", true);
    assert.match(renderer.screen.captureText(), /Context warning threshold: 83/u);
    inherited();
    await click("Show section");
    assert.ok(renderer.screen.getByRole("textbox", { name: "Context warning threshold percent" }));
    await select("Profile selected Skill IDs");
    assert.match(renderer.screen.captureText(), /Profile selected Skill IDs: \["review"\]/u);
    inherited();
    await click("Show section");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Profile selected Skill IDs (JSON array)" }).node
        ?.value,
      '["review"]',
    );
    await select("Context usage indicator");
    assert.match(renderer.screen.captureText(), /Context usage indicator: hide/u);
    inherited();
    await click("Show section");
    assert.ok(renderer.screen.getByRole("button", { name: "Context usage: hidden" }));
    await select("Runtime context side");
    assert.match(renderer.screen.captureText(), /Runtime context side: right/u);
    inherited();
    await click("Show section");
    // Show opens the Sidebar layout dialog and its module menu without changing the preference.
    assert.ok(renderer.screen.getByRole("dialog", { name: "Sidebar layout" }));
    assert.ok(renderer.screen.getByRole("dialog", { name: "Runtime context menu" }));
    assert.equal(
      focusRequests.at(-1),
      renderer.screen.getByRole("button", { name: "Move left" }).nodeId,
    );
    await click("Close module menu");
    await click("Close sidebar layout");
    await select("Context summary prompt");
    assert.match(
      renderer.screen.captureText(),
      /Context summary prompt: Prompt contents are not shown in search/u,
    );
    assert.doesNotMatch(
      renderer.screen.captureText(),
      /Private summary text must not become a search preview/u,
    );
    await click("Close search");
    assert.deepEqual(plainJson(peer.resolveDraft(child.profile.id)), before);
    assert.deepEqual(plainJson(catalog.loadProfile(child.profile.id)), savedBefore);
    assert.equal(peer.getDraftName?.(child.profile.id), "Unsaved family name");
  },
);

// The control each field lives in, named as a user sees it (the oracle for the reveal).
const EXPECTED_CONTROL: Readonly<Record<string, RegExp>> = {
  name: /^Profile name$/u,
  theme: /^Dark appearance$/u,
  contrast: /^High contrast$/u,
  spacing: /^Compact spacing$/u,
  textDisplay: /^ASCII text$/u,
  contextUsage: /^Context usage: /u,
  subscriptionUsage: /^Subscription usage: /u,
  "color.canvas": /^Appearance color$/u,
  credentialReference: /^Credential reference source$/u,
  modelReference: /^Model reference source$/u,
  "modelControls.effort": /^Models$/u,
  "modelControls.thinking": /^Models$/u,
  "modelControls.budget": /^Models$/u,
  instructions: /^Profile instructions$/u,
  "context.warningThreshold": /^Context warning threshold percent$/u,
  "context.compaction": /^Context compaction: /u,
  "context.boundary": /^Context boundary: /u,
  "context.method": /^Context method: /u,
  "context.summaryPrompt": /^Custom summary prompt$/u,
  "context.source": /^Context follow source ID$/u,
  "skills.selectedSkillIds": /^Profile selected Skill IDs \(JSON array\)$/u,
  "skills.source": /^Skills follow source ID$/u,
  "sidebar.visible": /^(Hide|Show) Runtime context$/u,
  "sidebar.side": /^Move (left|right)$/u,
  "sidebar.expanded": /^(Collapse|Expand) Runtime context$/u,
  "appearance.source": /^Appearance follow source ID$/u,
  "authReferences.source": /^Auth reference follow source ID$/u,
  "pluginConfiguration.source": /^Plugin configuration follow source ID$/u,
  "instructions.source": /^Instructions follow source ID$/u,
};
// Every colour role shares the one Appearance color input, so one role stands for them all.
const REVEAL_GROUPS = [
  ["appearance"],
  ["authReferences", "pluginConfiguration", "instructions", "context", "skills"],
] as const;
for (const sections of REVEAL_GROUPS) {
  void test(
    `settings search Show section reveals ${sections.join(", ")} field controls within a small viewport`,
    { timeout: 60_000 },
    async (context) => {
      const fields = PROFILE_SETTING_DEFINITIONS.filter(
        (field) =>
          (sections as readonly string[]).includes(field.section) &&
          (!field.id.startsWith("color.") || field.id === "color.canvas"),
      );
      const viewport = { columns: 40, rows: 28 };
      const { peer, renderer, child, before, click, focusRequests } = await familySearchFixture(
        context,
        viewport,
        true,
      );
      // Credential and model references are read-only summaries: they are revealed, not focused.
      const readOnly = new Set(["credentialReference", "modelReference"]);
      const unlisted: string[] = [];
      for (const field of fields) {
        await click("Search profile settings");
        assert.ok(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Search fields" }),
            )
          ).ok,
        );
        assert.ok((await renderer.user.fill(field.label)).ok);
        assert.ok((await renderer.user.idle()).ok);
        const result = renderer.screen.queryByRole("listitem", { name: field.label });
        if (!result) {
          unlisted.push(field.id);
          await click("Close search");
          continue;
        }
        assert.ok((await renderer.user.clickTarget(result)).ok, renderer.screen.captureText());
        assert.ok((await renderer.user.idle()).ok);
        await click("Show section");
        assert.ok((await renderer.user.idle()).ok);
        const requested = focusRequests.shift();
        const detail = `${field.id}\n${renderer.screen.captureText()}`;
        assert.ok(requested, detail);
        assert.equal(focusRequests.length, 0, `${field.id}: one focus request per reveal`);
        const node = renderer.output.accessibility.nodes.find((entry) => entry.id === requested);
        const expected = EXPECTED_CONTROL[field.id];
        assert.ok(expected, `${field.id} has no expected control`);
        assert.match(node?.name ?? "", expected, detail);
        const bounds = node?.bounds;
        assert.ok(
          bounds &&
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.row >= 0 &&
            bounds.row + bounds.height <= viewport.rows &&
            bounds.column + bounds.width <= viewport.columns,
          detail,
        );
        assert.equal(
          renderer.output.interaction.focusOrder.some((id) => String(id) === requested),
          // A disabled entry point (no model catalogue in this fixture) is revealed, not focused.
          !readOnly.has(field.id) && node !== undefined && !node.state.disabled,
          detail,
        );
        // The searched colour role is the one the input edits.
        if (field.color) assert.match(renderer.screen.captureText(), /Color canvas/u, detail);
        if (field.id.startsWith("sidebar.")) {
          await click("Close module menu");
          await click("Close sidebar layout");
        }
      }
      assert.deepEqual(unlisted, []);
      assert.deepEqual(plainJson(peer.resolveDraft(child.profile.id)), before);
    },
  );
}

void test(
  "Context source search reflects actual follow state without applying typed targets",
  { timeout: 80_000 },
  async () => {
    const service = await recordedServiceFixture("context-source-search", "client.runtime.open");
    let disposeUi: (() => void) | undefined;
    try {
      const peer = service.peer;
      const initial = await peer.openWorkspace();
      const profileId = initial.runtime.profile.id;
      const parent = await peer.createProfile("Context origin");
      assert.equal(parent.status, "created");
      if (parent.status !== "created") throw new Error("Context source profile unavailable");
      const parentId = parent.profile.id;
      const setContext = peer.setContextSettings.bind(peer);
      const setSource = peer.setContextSource.bind(peer);
      await peer.openDraft(parentId);
      await setContext(parentId, { updates: { warningThreshold: 76 } });
      assert.equal((await peer.saveDraft(parentId)).status, "saved");
      await peer.openDraft(profileId);
      await setSource(profileId, "follow", parentId);
      assert.equal((await peer.saveDraft(profileId)).status, "saved");
      const editor = createProfileEditor({ id: profileId, label: "Context child" }, peer, () => {});
      disposeUi = () => editor.dispose();
      const renderer = testRender(editor.source, {
        viewport: { columns: 110, rows: 42 },
        actions: editor.actions,
      });
      disposeUi = () => {
        try {
          assert.ok(renderer.dispose().ok);
        } finally {
          editor.dispose();
        }
      };
      await waitForNativeWorkspace(
        editor,
        renderer,
        () => {
          const button = renderer.screen.queryByRole("button", { name: "Search profile settings" });
          return !!button?.node?.bounds && !button.node.state.disabled;
        },
        "current Context source editor",
      );
      const before = plainJson(peer.resolveDraft(profileId));
      const click = async (name: string) => {
        assert.ok(
          (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        );
        assert.ok((await renderer.user.idle()).ok);
      };
      const inspect = async (keyboard: boolean) => {
        await click("Search profile settings");
        assert.ok(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Search fields" }),
            )
          ).ok,
        );
        assert.ok((await renderer.user.fill("Context follow source ID")).ok);
        assert.ok((await renderer.user.idle()).ok);
        const result = renderer.screen.getByRole("listitem", { name: "Context follow source ID" });
        if (keyboard) {
          for (let tabs = 0; tabs < 16 && renderer.screen.queryFocused() !== result.nodeId; tabs++)
            assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          assert.equal(renderer.screen.queryFocused(), result.nodeId);
          assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        } else assert.ok((await renderer.user.clickTarget(result)).ok);
        assert.ok((await renderer.user.idle()).ok);
      };
      await inspect(true);
      assert.ok(
        renderer.screen.captureText().includes(`Context follow source ID: ${parentId}`),
        renderer.screen.captureText(),
      );
      assert.equal(peer.resolveDraft(profileId).sections.context.values["warningThreshold"], 76);
      await click("Show section");
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Context follow source ID" }),
          )
        ).ok,
      );
      assert.ok((await renderer.user.fill("unapplied-context-target")).ok);
      await inspect(false);
      assert.ok(
        renderer.screen.captureText().includes(`Context follow source ID: ${parentId}`),
        renderer.screen.captureText(),
      );
      assert.deepEqual(plainJson(peer.resolveDraft(profileId)), before);
      await click("Show section");
      await click("Context freeze");
      await waitForNativeWorkspace(
        editor,
        renderer,
        () => peer.getContextSourceKind?.(profileId) === "snapshot",
        "frozen Context source",
      );
      await inspect(false);
      assert.match(renderer.screen.captureText(), /Context follow source ID: No follow source/u);
      assert.match(renderer.screen.captureText(), /frozen snapshot/u);
      assert.equal(peer.resolveDraft(profileId).sections.context.values["warningThreshold"], 76);
      const other = createRemoteProfilePeer(await service.connect("user"));
      await other.openDraft(profileId);
      assert.equal(other.getContextFollowSourceId?.(profileId), parentId);
      assert.equal(other.getContextSourceKind?.(profileId), "follow");
      assert.equal(other.resolveDraft(profileId).sections.context.values["warningThreshold"], 76);
    } finally {
      try {
        disposeUi?.();
      } finally {
        await service.close();
      }
    }
  },
);

void test(
  "requested model settings search preserves inherited values without provider effects",
  { timeout: 32000 },
  async () => {
    const catalog = new ProfileDraftCatalog({
      profiles: new Map(),
      schemas: {
        ...schemas,
        authReferences: {
          kind: "object",
          fields: {
            credentialReference: { kind: "string", binding: "credential", required: true },
            modelReference: { kind: "string", binding: "model", required: true },
            modelControls: { kind: "string" },
          },
        },
      },
      builtin: {
        revision: "builtin",
        sections: {
          authReferences: { credentialReference: "account", modelReference: "model" },
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(["account"]), model: new Set(["model"]) },
    });
    assert.equal(
      catalog.createProfile("parent", "Parent", {
        authReferences: {
          local: {
            credentialReference: "account",
            modelReference: "model",
            modelControls: JSON.stringify({ effort: "high" }),
          },
        },
      }).status,
      "created",
    );
    assert.equal(
      catalog.createProfile("child", "Child", {
        authReferences: {
          source: { kind: "follow", profileId: "parent", section: "authReferences" },
        },
      }).status,
      "created",
    );
    const base = createProfileEditorPeer(catalog, "model-search");
    const effects: string[] = [];
    let metadataRead = false;
    const peer = {
      ...base,
      listProviderBindings: async () => {
        metadataRead = true;
        return [
          {
            label: "Configured",
            credentialReference: "account",
            modelReference: "model",
            family: "responses" as const,
            model: "gpt-5",
          },
        ];
      },
      selectProviderBinding: async () => {
        effects.push("selection");
        return base.resolveDraft("child");
      },
      listReportedModels: async () => {
        effects.push("provider-query");
        throw new Error("Search must not query a provider");
      },
    };
    const editor = createProfileEditor({ id: "child", label: "Child" }, peer, () => {});
    const renderer = testRender(editor.source, {
      viewport: { columns: 110, rows: 50 },
      actions: editor.actions,
    });
    const click = async (name: string) => {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        name,
      );
      await renderer.user.idle();
    };
    try {
      await waitForNativeWorkspace(
        editor,
        renderer,
        () => {
          const button = renderer.screen.queryByRole("button", { name: "Search profile settings" });
          return !!button?.node && !button.node.state.disabled && metadataRead;
        },
        "configured model metadata",
      );
      const before = plainJson(base.resolveDraft("child"));
      await click("Search profile settings");
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Search fields" }),
          )
        ).ok,
      );
      assert.ok((await renderer.user.fill("Requested")).ok);
      await renderer.user.idle();
      for (const [label, expected] of [
        ["Requested model effort", "Requested model effort: high"],
        ["Requested model thinking", "Requested model thinking: Unsupported for configured model"],
        [
          "Requested thinking budget",
          "Requested thinking budget: Unsupported for configured model",
        ],
      ] as const) {
        assert.ok(
          (await renderer.user.clickTarget(renderer.screen.getByRole("listitem", { name: label })))
            .ok,
        );
        await renderer.user.idle();
        assert.ok(renderer.screen.captureText().includes(expected), renderer.screen.captureText());
        assert.deepEqual(plainJson(base.resolveDraft("child")), before);
      }
      await click("Close search");
      assert.deepEqual(effects, []);
      assert.equal(base.hasUnsavedChanges("child"), false);
    } finally {
      assert.ok(renderer.dispose().ok);
      editor.dispose();
    }
  },
);
