import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import type { UIActionHandler, UIActionRegistry } from "@sytui/jsx";
import {
  dispatchRefused,
  keyboardContext,
  liveCommandId,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { withInvoker } from "../../../../tests/helpers/react-view.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type {
  EffectiveMcpSettings,
  McpSettingsMutation,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import {
  createMcpSettingsEditor,
  type McpEditorIdentity,
  type McpSettingsEditor,
} from "./settings-editor.tsx";

const invokerId = "mcp-settings-opener";

function assertPaintedControl(
  renderer: ReturnType<typeof testRender>,
  role: "button" | "listitem",
  name: string,
): void {
  const bounds = renderer.screen.getByRole(role, { name }).node?.bounds;
  const frame = renderer.frame;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
  assert.ok(bounds.column >= 0 && bounds.row >= 0);
  assert.ok(bounds.column + bounds.width <= frame.columns);
  assert.ok(bounds.row + bounds.height <= frame.rows);
  const spans = frame.spans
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
    .toSorted((left, right) => left.row - right.row || left.startColumn - right.startColumn);
  assert.ok(
    spans
      .map(({ text }) => text)
      .join("")
      .includes(name),
    `Unpainted control: ${name}`,
  );
}

function assertCompactControls(renderer: ReturnType<typeof testRender>): void {
  assert.equal(renderer.frame.columns, 80);
  assert.equal(renderer.frame.rows, 24);
  for (const name of [
    "Refresh",
    "Previous server",
    "Next server",
    "Scope global",
    "Scope project",
    "Scope profile",
    "Enable preference",
    "Disable preference",
    "Save",
    "Clear override",
    "Close",
  ])
    assertPaintedControl(renderer, "button", name);
  const bounds = renderer.screen.getByRole("textbox", { name: "Existing server ID" }).node?.bounds;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
  assert.ok(bounds.column >= 0 && bounds.row >= 0);
  assert.ok(bounds.column + bounds.width <= renderer.frame.columns);
  assert.ok(bounds.row + bounds.height <= renderer.frame.rows);
  assert.ok(renderer.screen.captureText().includes("Existing server ID:"));
}

function renderEditor(editor: McpSettingsEditor) {
  try {
    return renderViewSpied(
      withInvoker(editor.source, {
        id: invokerId,
        label: "Open MCP settings",
        commandId: "test.open",
      }),
      { viewport: { columns: 80, rows: 24 } },
    );
  } catch (error) {
    editor.dispose();
    throw error;
  }
}

/** Every command the editor's controls own while mounted, captured for later stale use. */
function mountedActions(
  registry: UIActionRegistry,
): readonly (readonly [string, UIActionHandler])[] {
  return [
    "mcp.refresh",
    "mcp.save",
    "mcp.clear",
    "mcp.close",
    "mcp.enable",
    "mcp.disable",
    "mcp.scope.global",
    "mcp.scope.project",
    "mcp.scope.profile",
  ].flatMap((baseId) => {
    const id = liveCommandId(registry, baseId);
    const handler = registry.getHandler(id);
    return handler ? [[id, handler] as const] : [];
  });
}

function disposeEditor(renderer: ReturnType<typeof testRender>, editor: McpSettingsEditor): void {
  try {
    assert.equal(renderer.dispose().ok, true);
  } finally {
    editor.dispose();
  }
}

await test("user edits scoped MCP preferences without activating or granting servers", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-editor-"));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(join(root, "state"), { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let requests = 0;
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
          requests++;
          throw new Error("unexpected producer activation");
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const created = await peer.createProfile("MCP editor");
    assert.equal(created.status, "created");
    if (created.status !== "created") throw new Error("profile creation failed");
    const profileId = created.profile.id;
    const server = {
      id: "inert",
      name: "Inert",
      enabled: true,
      transport: { kind: "stdio" as const, command: "/not-an-executable", argv: [] },
    };
    await peer.setMcpSettings(profileId, "global", 0, server);
    await peer.setMcpSettings(profileId, "global", 1, {
      ...server,
      id: "unrelated",
      enabled: false,
    });
    for (const id of ["later-3", "later-4", "later-5", "later-6"]) {
      const current = await peer.getMcpSettings(profileId);
      await peer.setMcpSettings(profileId, "global", current.revision, {
        ...server,
        id,
        name: id,
      });
    }
    let identity: McpEditorIdentity = {
      profileId,
      sessionId: "session-a",
      generation: 1,
      open: true,
      connected: true,
    };
    let reads = 0;
    let writes = 0;
    let failRead = false;
    let loseMutationResponse = false;
    let pending: Promise<EffectiveMcpSettings> | undefined;
    let pendingMutation: Promise<McpSettingsMutation> | undefined;
    let closed = 0;
    const editor = createMcpSettingsEditor({
      invokerId,
      peer: {
        getMcpSettings: async (id) => {
          reads++;
          if (failRead) throw new Error("secret-command-and-credential");
          return pending ?? peer.getMcpSettings(id);
        },
        setMcpSettings: async (...args) => {
          writes++;
          const result = await (pendingMutation ?? peer.setMcpSettings(...args));
          if (loseMutationResponse) throw new Error("synthetic lost mutation response");
          return result;
        },
        clearMcpSettings: (...args) => {
          writes++;
          return peer.clearMcpSettings(...args);
        },
      },
      getIdentity: () => identity,
      onClose: () => {
        closed++;
      },
    });
    const { renderer, registry } = renderEditor(editor);
    async function click(name: string): Promise<void> {
      assertPaintedControl(renderer, "button", name);
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.equal(result.ok, true);
      await renderer.user.idle();
      if (renderer.screen.queryByRole("dialog", { name: "MCP preferences" }))
        assertCompactControls(renderer);
    }
    async function action(name: string): Promise<void> {
      await renderer.user.idle();
      const id = liveCommandId(registry, name);
      await registry.getHandler(id)?.(keyboardContext(id));
      await renderer.user.idle();
      if (renderer.screen.queryByRole("dialog", { name: "MCP preferences" }))
        assertCompactControls(renderer);
    }
    async function pressButton(name: string): Promise<void> {
      assertPaintedControl(renderer, "button", name);
      for (let step = 0; step < 16; step++) {
        const target = renderer.screen.getByRole("button", { name });
        if (renderer.screen.queryFocused() === target.nodeId) break;
        assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      }
      const target = renderer.screen.getByRole("button", { name });
      assert.ok(target.nodeId);
      renderer.screen.assertFocus(target.nodeId);
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await renderer.user.idle();
      if (renderer.screen.queryByRole("dialog", { name: "MCP preferences" }))
        assertCompactControls(renderer);
    }
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      assertCompactControls(renderer);
      assert.equal(reads, 0);
      await click("Refresh");
      await renderer.screen.waitForText(/Preferences loaded/u);
      assert.ok(renderer.screen.captureText().includes("enabled · global"));
      assert.equal(
        renderer.screen.queryByRole("listitem", { name: "later-5: enabled · global" }),
        null,
      );
      const beforeNavigation = await peer.getMcpSettings(profileId);
      const writesBeforeNavigation = writes;
      for (let step = 0; step < 4; step++) await pressButton("Next server");
      assert.ok(renderer.screen.captureText().includes("Effective later-5: enabled"));
      assertPaintedControl(renderer, "listitem", "later-5: enabled · global");
      await pressButton("Disable preference");
      assert.equal(writes, writesBeforeNavigation);
      assert.deepEqual(await peer.getMcpSettings(profileId), beforeNavigation);
      assert.equal(requests, 0);
      await pressButton("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      const afterKeyboardSave = await peer.getMcpSettings(profileId);
      assert.equal(afterKeyboardSave.servers["later-5"]?.source, "project");
      assert.equal(afterKeyboardSave.servers["later-5"]?.definition.enabled, false);
      assert.deepEqual(
        afterKeyboardSave.servers["later-5"]?.definition.transport,
        server.transport,
      );
      await click("Next server");
      await click("Previous server");
      assert.ok(renderer.screen.captureText().includes("Effective later-5: disabled"));
      assertPaintedControl(renderer, "listitem", "later-6: enabled · global");
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", { name: "later-6: enabled · global" }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
      assert.ok(renderer.screen.captureText().includes("Effective later-6: enabled"));
      await click("Protocol: 2025-11-25");
      await click("Protocol: 2026-07-28");
      assertPaintedControl(renderer, "button", "Protocol: 2024-11-05");
      assert.equal(writes, writesBeforeNavigation + 1);
      assert.deepEqual(await peer.getMcpSettings(profileId), afterKeyboardSave);
      assert.equal(requests, 0);
      await click("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      const afterPointerSave = await peer.getMcpSettings(profileId);
      assert.equal(afterPointerSave.servers["later-6"]?.source, "project");
      assert.equal(afterPointerSave.servers["later-6"]?.definition.enabled, true);
      assert.deepEqual(afterPointerSave.servers["later-6"]?.definition.transport, {
        ...server.transport,
        protocolVersion: "2024-11-05",
      });
      assert.equal(afterPointerSave.servers["later-5"]?.definition.enabled, false);
      const input = await renderer.user.clickTarget(
        renderer.screen.getByRole("textbox", { name: "Existing server ID" }),
      );
      assert.equal(input.ok, true);
      assert.equal((await renderer.user.fill("inert")).ok, true);
      await renderer.user.idle();
      assertPaintedControl(renderer, "button", "Protocol: 2025-11-25");
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      const globalScope = renderer.screen.getByRole("button", { name: "Scope global" });
      assert.ok(globalScope.nodeId);
      renderer.screen.assertFocus(globalScope.nodeId);
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await renderer.user.idle();
      assert.ok(renderer.screen.captureText().includes("Write scope: global"));
      await click("Enable preference");
      await click("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      await click("Scope project");
      const beforeInheritedClear = writes;
      await action("mcp.clear");
      assert.equal(writes, beforeInheritedClear);
      await click("Disable preference");
      await click("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      assert.equal(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.enabled,
        false,
      );
      assert.equal((await peer.getMcpSettings(profileId)).servers["inert"]?.source, "project");
      assert.deepEqual(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.transport,
        server.transport,
      );
      const beforeTransportChange = await peer.getMcpSettings(profileId);
      await peer.setMcpSettings(profileId, "project", beforeTransportChange.revision, {
        ...server,
        enabled: false,
        transport: { kind: "stdio", command: "/not-an-executable-project", argv: [] },
      });
      await click("Refresh");
      await renderer.screen.waitForText(/Preferences loaded/u);
      await click("Scope global");
      const beforeBroaderWrite = writes;
      const beforeBroaderSettings = await peer.getMcpSettings(profileId);
      await action("mcp.save");
      await action("mcp.clear");
      assert.equal(writes, beforeBroaderWrite);
      assert.deepEqual(await peer.getMcpSettings(profileId), beforeBroaderSettings);
      assert.ok(renderer.screen.captureText().includes("below the effective source"));
      await click("Scope project");
      await click("Clear override");
      await renderer.screen.waitForText(/inheritance restored/u);
      assert.equal((await peer.getMcpSettings(profileId)).servers["inert"]?.source, "global");
      assert.equal(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.enabled,
        true,
      );
      assert.deepEqual(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.transport,
        server.transport,
      );
      await click("Scope global");
      const actual = await peer.getMcpSettings(profileId);
      await peer.setMcpSettings(profileId, "profile", actual.revision, {
        ...server,
        enabled: false,
        transport: { kind: "stdio", command: "/not-an-executable-profile", argv: [] },
      });
      await click("Save");
      await renderer.screen.waitForText(/Revision conflict/u);
      const afterConflict = writes;
      await action("mcp.save");
      assert.equal(writes, afterConflict);
      await action("mcp.refresh");
      const beforeProfileHidden = writes;
      const profileVisible = await peer.getMcpSettings(profileId);
      await action("mcp.save");
      await action("mcp.clear");
      assert.equal(writes, beforeProfileHidden);
      assert.deepEqual(await peer.getMcpSettings(profileId), profileVisible);
      await click("Scope profile");
      await click("Enable preference");
      await click("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      assert.deepEqual(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.transport,
        profileVisible.servers["inert"]?.definition.transport,
      );
      await click("Clear override");
      await renderer.screen.waitForText(/inheritance restored/u);
      assert.deepEqual(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.transport,
        server.transport,
      );
      await click("Scope global");
      await click("Disable preference");
      loseMutationResponse = true;
      await click("Save");
      await renderer.screen.waitForText(/Change outcome unknown/u);
      assert.equal(
        (await peer.getMcpSettings(profileId)).servers["inert"]?.definition.enabled,
        false,
      );
      const writesAfterLostResponse = writes;
      await action("mcp.save");
      await action("mcp.clear");
      assert.equal(writes, writesAfterLostResponse);
      loseMutationResponse = false;
      await click("Refresh");
      await renderer.screen.waitForText(/Preferences loaded/u);
      await click("Enable preference");
      await click("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      const afterLayerEdits = writes;
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Existing server ID" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.fill("inert")).ok, true);
      let releaseMutation!: (value: McpSettingsMutation) => void;
      pendingMutation = new Promise((resolve) => {
        releaseMutation = resolve;
      });
      const delayedSave = mountedAction(registry, "mcp.save")();
      const readsBeforeSwitch = reads;
      const oldSessionActions = mountedActions(registry);
      identity = { ...identity, sessionId: "session-b", generation: 2 };
      editor.invalidate();
      releaseMutation({ status: "updated", revision: actual.revision + 1 });
      await delayedSave;
      pendingMutation = undefined;
      assert.equal(reads, readsBeforeSwitch);
      assert.ok(!renderer.screen.captureText().includes("Preference saved"));
      const writesBeforeStaleActions = writes;
      for (const [id, run] of oldSessionActions)
        await dispatchRefused(
          () => run(keyboardContext(id)),
          () => [reads, writes, closed],
        );
      assert.equal(reads, readsBeforeSwitch);
      assert.equal(writes, writesBeforeStaleActions);
      assert.equal(closed, 0);
      await action("mcp.refresh");
      let release!: (value: EffectiveMcpSettings) => void;
      pending = new Promise((resolve) => {
        release = resolve;
      });
      const late = mountedAction(registry, "mcp.refresh")();
      await editor.source.whenIdle();
      assert.ok(renderer.screen.captureText().includes("Loading preferences"));
      identity = { ...identity, profileId: "replacement-profile", generation: 2 };
      editor.invalidate();
      release(actual);
      await late;
      pending = undefined;
      await renderer.user.idle();
      assert.ok(!renderer.screen.captureText().includes("Preferences loaded"));
      await action("mcp.save");
      assert.equal(writes, afterLayerEdits + 1);
      identity = { ...identity, profileId, generation: 3, connected: false };
      editor.invalidate();
      const beforeDisconnected = reads;
      await action("mcp.refresh");
      assert.equal(reads, beforeDisconnected);
      identity = { ...identity, connected: true, generation: 4 };
      editor.invalidate();
      failRead = true;
      await action("mcp.refresh");
      assert.ok(renderer.screen.captureText().includes("Read failed"));
      assert.ok(!renderer.screen.captureText().includes("secret-command-and-credential"));
      assert.ok(!renderer.screen.captureText().includes("/not-an-executable"));
      assert.equal(
        (await peer.getMcpSettings(profileId)).servers["unrelated"]?.definition.enabled,
        false,
      );
      assert.equal(requests, 0);
      const oldClose = mountedAction(registry, "mcp.close");
      await click("Close");
      assert.equal(closed, 1);
      await action("mcp.close");
      assert.equal(closed, 1);
      await action("mcp.refresh");
      assert.equal(reads, beforeDisconnected + 1);
      failRead = false;
      const beforeReopen = reads;
      editor.reopen();
      await renderer.user.idle();
      assert.equal(reads, beforeReopen);
      assert.ok(renderer.screen.captureText().includes("Refresh to read preferences"));
      await dispatchRefused(oldClose, () => [reads, writes, closed]);
      assert.equal(closed, 1);
      await action("mcp.refresh");
      assert.ok(renderer.screen.captureText().includes("Preferences loaded"));
      const beforeReopenSettings = await peer.getMcpSettings(profileId);
      let releaseOld!: (value: EffectiveMcpSettings) => void;
      pending = new Promise((resolve) => {
        releaseOld = resolve;
      });
      const oldRead = mountedAction(registry, "mcp.refresh")();
      const secondClose = mountedAction(registry, "mcp.close");
      await secondClose();
      assert.equal(closed, 2);
      editor.reopen();
      const afterReopenReads = reads;
      releaseOld(beforeReopenSettings);
      await dispatchRefused(
        () => oldRead,
        () => [reads, writes, closed],
      );
      pending = undefined;
      await renderer.user.idle();
      assert.equal(reads, afterReopenReads);
      assert.ok(!renderer.screen.captureText().includes("Preferences loaded"));
      await dispatchRefused(secondClose, () => [reads, writes, closed]);
      assert.equal(closed, 2);
      await action("mcp.refresh");
      assert.deepEqual(await peer.getMcpSettings(profileId), beforeReopenSettings);
      await action("mcp.close");
      assert.equal(closed, 3);
    } finally {
      disposeEditor(renderer, editor);
    }
    const escapeEditor = createMcpSettingsEditor({
      invokerId,
      peer,
      getIdentity: () => ({ ...identity, connected: false }),
      onClose: () => {
        closed++;
      },
    });
    const { renderer: escapeRenderer, registry: escapeRegistry } = renderEditor(escapeEditor);
    const escapeHandlers = mountedActions(escapeRegistry);
    const runEscapeHandlers = async (): Promise<void> => {
      for (const [id, run] of escapeHandlers)
        await dispatchRefused(
          () => run(keyboardContext(id)),
          () => [reads, writes, closed],
        );
    };
    let notifications = 0;
    const unsubscribe = escapeEditor.source.subscribe(() => {
      notifications++;
    });
    try {
      assert.equal(escapeRenderer.native.acknowledgement.accepted, true);
      assert.ok(escapeRenderer.screen.captureText().includes("Unavailable · disconnected"));
      assert.equal((await escapeRenderer.user.keyboard({ key: "Escape" })).ok, true);
      await escapeRenderer.user.idle();
      assert.equal(closed, 4);
    } finally {
      disposeEditor(escapeRenderer, escapeEditor);
    }
    const notificationsAfterDispose = notifications;
    await runEscapeHandlers();
    identity = { ...identity, generation: identity.generation + 1 };
    escapeEditor.invalidate();
    escapeEditor.reopen();
    await runEscapeHandlers();
    assert.equal(closed, 4);
    assert.equal(notifications, notificationsAfterDispose);
    unsubscribe();
    let releaseDisposed!: (value: EffectiveMcpSettings) => void;
    const disposedRead = new Promise<EffectiveMcpSettings>((resolve) => {
      releaseDisposed = resolve;
    });
    const disposedEditor = createMcpSettingsEditor({
      invokerId,
      peer: {
        getMcpSettings: async () => disposedRead,
        setMcpSettings: peer.setMcpSettings.bind(peer),
        clearMcpSettings: peer.clearMcpSettings.bind(peer),
      },
      getIdentity: () => identity,
      onClose: () => {
        closed++;
      },
    });
    let disposedNotifications = 0;
    const unsubscribeDisposed = disposedEditor.source.subscribe(() => {
      disposedNotifications++;
    });
    try {
      const { renderer: disposedRenderer, registry: disposedRegistry } =
        renderEditor(disposedEditor);
      const inFlight = mountedAction(disposedRegistry, "mcp.refresh")();
      const disposedClose = mountedAction(disposedRegistry, "mcp.close");
      await disposedEditor.source.whenIdle();
      assert.equal(disposedRenderer.dispose().ok, true);
      disposedEditor.dispose();
      const beforeReply = disposedNotifications;
      releaseDisposed(await peer.getMcpSettings(profileId));
      await dispatchRefused(
        () => inFlight,
        () => [reads, writes, closed, disposedNotifications],
      );
      disposedEditor.invalidate();
      disposedEditor.reopen();
      await dispatchRefused(disposedClose, () => [reads, writes, closed, disposedNotifications]);
      assert.equal(disposedNotifications, beforeReply);
      assert.equal(closed, 4);
    } finally {
      unsubscribeDisposed();
      disposedEditor.dispose();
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

await test("HTTPS token editor accepts typing and paste and forgets secrets across save and server switches", async () => {
  const settings: EffectiveMcpSettings = {
    revision: 1,
    servers: Object.fromEntries(
      ["alpha", "beta"].map((id) => [
        id,
        {
          source: "global" as const,
          definition: {
            id,
            name: id,
            enabled: true,
            transport: { kind: "remote" as const, url: `https://${id}.example/mcp` },
          },
        },
      ]),
    ),
  };
  const saved: string[][] = [];
  const stored = new Set<string>();
  let failure = "MCP HTTP authentication failed (401)";
  const editor = createMcpSettingsEditor({
    invokerId,
    getIdentity: () => ({
      profileId: "profile",
      sessionId: "session",
      generation: 1,
      open: true,
      connected: true,
    }),
    onClose: () => {},
    peer: {
      getMcpSettings: async () => settings,
      setMcpSettings: async () => ({ status: "unchanged", revision: 1 }),
      clearMcpSettings: async () => ({ status: "unchanged", revision: 1 }),
    },
    credentials: {
      getMcpCredentialStatus: async (_profile, id) => stored.has(id),
      setMcpBearerToken: async (profile, id, token, origin) => {
        saved.push([profile, id, token, origin]);
        stored.add(id);
      },
      clearMcpCredential: async () => {},
    },
    connections: {
      listMcpConnections: async () => [],
      connectMcpServer: async () => {
        throw Object.assign(new Error(failure), { code: -32010 });
      },
      disconnectMcpServer: async () => [],
      refreshMcpTools: async () => [],
    },
  });
  const { renderer } = renderEditor(editor);
  const field = () => renderer.screen.getByRole("textbox", { name: "HTTPS bearer token" });
  const save = () => renderer.screen.getByRole("button", { name: "Save token" });
  async function click(name: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    await renderer.user.idle();
  }
  async function assertForgotten() {
    assert.ok((await renderer.user.clickTarget(field())).ok);
    for (const modifier of ["ctrl", "meta"] as const) {
      assert.ok((await renderer.user.keyboard({ key: "z", modifiers: [modifier] })).ok);
      await renderer.user.idle();
      assert.equal(field().node?.value ?? "", "");
      assert.equal(save().node?.state.disabled, true);
    }
  }
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await renderer.user.resize({ columns: 120, rows: 48 });
    await click("Refresh");
    await click("Previous server");
    for (const route of ["typing", "paste"] as const) {
      assert.equal(save().node?.state.disabled, true);
      assert.ok((await renderer.user.clickTarget(field())).ok);
      const token = `synthetic-${route}-secret`;
      assert.ok(
        (await (route === "typing" ? renderer.user.text(token) : renderer.user.paste(token))).ok,
      );
      await renderer.user.idle();
      assert.equal(save().node?.state.disabled, false);
      assert.doesNotMatch(renderer.screen.captureText(), new RegExp(token, "u"));
      await click("Save token");
      assert.match(renderer.screen.captureText(), /token stored/u);
      assert.deepEqual(saved.at(-1), ["profile", "alpha", token, "https://alpha.example"]);
      await assertForgotten();
    }
    assert.ok((await renderer.user.text("unsaved-switch-secret")).ok);
    await click("Next server");
    await assertForgotten();
    await click("Previous server");
    await assertForgotten();
    for (const [message, visible] of [
      [
        "MCP HTTP authentication failed (401)",
        /Authentication failed \(401\).*check the bearer token/u,
      ],
      ["MCP HTTPS TLS verification failed", /TLS verification failed.*cannot be bypassed/u],
    ] as const) {
      failure = message;
      await click("Connect");
      assert.match(renderer.screen.captureText(), visible);
    }
    assert.equal(saved.length, 2, "undo and server switching never write credentials");
  } finally {
    disposeEditor(renderer, editor);
  }
});
