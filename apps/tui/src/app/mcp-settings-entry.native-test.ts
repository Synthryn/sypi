import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { parseControlFrame } from "../../../../packages/protocol/src/session-contract.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
  type McpSettingsTarget,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  detached,
  dispatchRefused,
  liveCommandId,
  mountedAction,
  renderNodeSpied,
  type HandlerWrap,
  type SpiedRender,
} from "../../../../tests/helpers/action-spy.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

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

function capture(profileId = "work", sessionId = `session-${profileId}`, generation = "1") {
  const identity = { runtimeId: "mcp-runtime", historyId: "mcp-history", sessionId };
  const execution = {
    profileId,
    runId: `run-${sessionId}`,
    generation,
    configRevision: "admitted-a",
  };
  const stop = {
    identity,
    execution,
    submissionId: `task-${sessionId}`,
    status: "active" as const,
  };
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: stop.submissionId,
            disposition: "started",
            execution,
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("invalid MCP workspace fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    profile: { id: profileId, label: profileId },
    projection: replay.projection,
    transcript: [
      {
        id: "retained",
        kind: "assistant",
        status: "completed",
        content: "Retained MCP transcript",
      },
    ],
  };
  return { snapshot, frame, stop };
}

function fixture(mode: "full" | "minimal", configured = true, wrap?: HandlerWrap) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-mcp-host-")));
  try {
    return createFixture(root, mode, configured, wrap);
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function createFixture(
  root: string,
  mode: "full" | "minimal",
  configured: boolean,
  wrap?: HandlerWrap,
) {
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const stateDirectory = join(root, "state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  const store = new McpSettingsStore({ rootDirectory: stateDirectory, workspaceDirectory });
  const server = {
    id: "inert",
    name: "Inert",
    enabled: true,
    transport: { kind: "stdio" as const, command: "/not-an-executable", argv: [] },
  };
  const settingsTarget = {
    scope: "global" as const,
    workspaceIdentity: workspaceDirectory,
    profileId: "work",
  };
  store.set(settingsTarget, 0, server);
  store.set(settingsTarget, 1, { ...server, id: "unrelated", enabled: false });
  const initial = capture();
  const clientId = "mcp-host";
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["work", "personal"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: { id, displayName: id, revision: "1", sections: {} },
        },
      ]),
    ),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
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
  const base = createProfileEditorPeer(catalog, clientId);
  const rpc: { method: string; params: Record<string, unknown> }[] = [];
  const publications: string[] = [];
  const sends: Uint8Array[] = [];
  const stops: unknown[][] = [];
  let heldMethod: string | undefined;
  let releaseHeld: (() => void) | undefined;
  let loseMutation = false;
  const remote = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected MCP settings request");
      const params = Object.fromEntries(Object.entries(request.params ?? {}));
      rpc.push({ method: request.method, params });
      const profileId = params["profileId"];
      assert.ok(profileId === "work" || profileId === "personal");
      let result: unknown;
      if (request.method === "client.mcp.settings.get") {
        assert.deepEqual(Object.keys(params), ["profileId"]);
        result = resolveEffectiveMcpSettings(store.read(), workspaceDirectory, profileId);
      } else {
        const scope = params["scope"];
        const revision = params["expectedRevision"];
        assert.ok(scope === "global" || scope === "project" || scope === "profile");
        assert.ok(typeof revision === "number");
        const writeTarget: McpSettingsTarget = {
          scope,
          workspaceIdentity: workspaceDirectory,
          profileId,
        };
        if (request.method === "client.mcp.settings.set") {
          result = store.set(writeTarget, revision, params["server"]);
        } else {
          assert.equal(request.method, "client.mcp.settings.clear");
          const id = params["serverId"];
          assert.ok(typeof id === "string");
          result = store.clear(writeTarget, revision, id);
        }
      }
      if (request.method === heldMethod) {
        heldMethod = undefined;
        await new Promise<void>((resolve) => {
          releaseHeld = resolve;
        });
      }
      if (loseMutation && request.method === "client.mcp.settings.set")
        throw new Error("synthetic response lost after preference write");
      const json = parseControlFrame(new TextEncoder().encode(`${JSON.stringify(result)}\n`));
      return encodeRpcResponse(request.id, { result: json.value });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  let latestRequest: Promise<unknown> | undefined;
  function track<T>(request: Promise<T>): Promise<T> {
    latestRequest = request;
    return request;
  }
  const profiles = ["work", "personal"].map((id) => ({ id, label: id, revision: "1" }));
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    initialStopTarget: initial.stop,
    presentationMode: mode,
    profilePeer: {
      ...base,
      ...(configured
        ? {
            getMcpSettings: (id: string) => track(remote.getMcpSettings(id)),
            setMcpSettings: (...args: Parameters<typeof remote.setMcpSettings>) =>
              track(remote.setMcpSettings(...args)),
            clearMcpSettings: (...args: Parameters<typeof remote.clearMcpSettings>) =>
              track(remote.clearMcpSettings(...args)),
          }
        : {}),
      listProfiles: () => profiles,
      profileCommandId: (id) => `profile.pick.${id}`,
      selectProfile: async (id) => {
        const next = capture(id);
        return {
          runtime: next.snapshot,
          snapshotFrame: next.frame,
          savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
          profiles,
          providerLabel: "Synthetic",
        };
      },
      saveDraft: (id) => {
        publications.push(`save:${id}`);
        return base.saveDraft(id);
      },
    },
    sendFrame: async (frame) => {
      sends.push(frame.slice());
    },
    requestResync: (reason) => {
      throw new Error(`unexpected MCP resync: ${reason}`);
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async () => {
        throw new Error("no approval decision authorized");
      },
    },
  });
  let spied: SpiedRender;
  try {
    spied = renderNodeSpied(
      createElement(workspace.Frame),
      {
        viewport: { columns: 140, rows: 56 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      },
      wrap,
    );
  } catch (error) {
    workspace.dispose();
    throw error;
  }
  const { renderer, registry } = spied;
  const idle = () => renderer.user.idle();
  async function click(role: "button" | "textbox" | "listitem" | "switch" | "radio", name: string) {
    if (
      renderer.screen.queryByRole("dialog", { name: "MCP preferences" }) &&
      (role === "button" || role === "listitem")
    )
      assertPaintedControl(renderer, role, name);
    const result = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
    assert.ok(result.ok);
    assert.equal(result.value.pointer?.activated, true);
    await idle();
    if (
      configured &&
      renderer.frame.columns === 80 &&
      renderer.frame.rows === 24 &&
      renderer.screen.queryByRole("dialog", { name: "MCP preferences" })
    )
      assertCompactControls(renderer);
  }
  async function focus(role: "button" | "textbox" | "listitem", name: string) {
    for (let step = 0; step < 32; step++) {
      const target = renderer.screen.getByRole(role, { name });
      if (renderer.screen.queryFocused() === target.nodeId) break;
      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    }
    const target = renderer.screen.getByRole(role, { name });
    assert.ok(target.nodeId);
    renderer.screen.assertFocus(target.nodeId);
  }
  async function enter(role: "button" | "listitem", name: string) {
    if (renderer.screen.queryByRole("dialog", { name: "MCP preferences" }))
      assertPaintedControl(renderer, role, name);
    await focus(role, name);
    assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
    await idle();
    if (
      configured &&
      renderer.frame.columns === 80 &&
      renderer.frame.rows === 24 &&
      renderer.screen.queryByRole("dialog", { name: "MCP preferences" })
    )
      assertCompactControls(renderer);
  }
  /** Full has a Search button; Minimal opens the same palette through its Ctrl+P binding. */
  const journey = createNativeJourney(renderer);
  async function openPalette(keyboard: boolean) {
    if (mode === "full") {
      assert.match(renderer.screen.captureText(), /\bSearch\b/u);
      if (keyboard) await enter("button", "Search");
      else await click("button", "Search");
    } else {
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      await idle();
    }
  }
  /** Uses the top-bar button when drawn (Full, outside Settings); otherwise the palette command. */
  async function navigate(name: "Session" | "Profiles") {
    if (renderer.screen.queryByRole("button", { name })) return click("button", name);
    await journey.searchCommands(name);
    await click("listitem", name);
  }
  /** Opens a Settings section by command id; the top bar also has a "Profiles" button. */
  async function showSection(id: string) {
    const find = () => {
      const entry = renderer.output.interaction.commandTargets.find((candidate) =>
        candidate.semanticCommandId.includes(`profile.shell.nav.${id}`),
      );
      return renderer.accessibility.nodes.find(
        (node) => node.id === String(entry?.nodeId) && !node.state.disabled,
      );
    };
    await renderer.screen.waitFor(() => find() ?? null, { attempts: 100 });
    const nav = find();
    assert.ok(nav?.bounds);
    assert.ok((await renderer.user.click(nav.bounds.column + 1, nav.bounds.row)).ok);
    await idle();
  }
  async function open(keyboard = false) {
    await openPalette(keyboard);
    if (keyboard) await focus("textbox", "Scoped search");
    else await click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill("@commands MCP preferences")).ok);
    await idle();
    if (keyboard) await enter("listitem", "MCP preferences");
    else await click("listitem", "MCP preferences");
    assert.ok(renderer.screen.queryByRole("dialog", { name: "MCP preferences" }));
    assert.ok((await renderer.user.resize({ columns: 80, rows: 24 })).ok);
    await idle();
    if (configured) assertCompactControls(renderer);
    else assertPaintedControl(renderer, "button", "Close");
    assertPaintedControl(renderer, "button", "Stop current task");
  }
  function origin(commandId: string): UIActionContext {
    const liveId = liveCommandId(registry, commandId);
    const target = renderer.output.interaction.commandTargets.find(
      (item) => item.semanticCommandId === liveId,
    );
    assert.ok(target);
    return {
      commandId: liveId,
      actionId: String(target.actionId),
      nodeId: String(target.nodeId),
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    };
  }
  function retain(commandId: string) {
    const action = mountedAction(registry, commandId);
    const input = origin(commandId);
    return () => action(input);
  }
  function assertInvokerFocus(): void {
    if (mode === "minimal") {
      // Minimal has no Search button to return to: the palette's keybinding has no opener node.
      assert.equal(renderer.screen.queryByRole("textbox", { name: "Scoped search" }), null);
      return;
    }
    const invoker = renderer.screen.getByRole("button", { name: "Search" });
    assert.ok(invoker.nodeId);
    renderer.screen.assertFocus(invoker.nodeId);
  }
  let disposed = false;
  return {
    workspace,
    registry,
    renderer,
    initial,
    catalog,
    rpc,
    publications,
    sends,
    stops,
    idle,
    click,
    focus,
    enter,
    open,
    navigate,
    showSection,
    origin,
    retain,
    assertInvokerFocus,
    effective: () => resolveEffectiveMcpSettings(store.read(), workspaceDirectory, "work"),
    hold(method: string) {
      heldMethod = method;
    },
    loseMutationResponse() {
      loseMutation = true;
    },
    request() {
      assert.ok(latestRequest);
      return latestRequest;
    },
    release() {
      assert.ok(releaseHeld);
      const release = releaseHeld;
      releaseHeld = undefined;
      release();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        try {
          workspace.dispose();
        } finally {
          releaseHeld?.();
          releaseHeld = undefined;
          rmSync(root, { recursive: true, force: true });
        }
      }
    },
  };
}

void test("workspace MCP preferences preserve active work without activating servers", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const current = fixture(mode, true, detached("mcp.refresh"));
    const { renderer, workspace } = current;
    const admitted = structuredClone(current.initial.stop);
    const keyboard = mode === "minimal";
    const activate = (name: string) =>
      keyboard ? current.enter("button", name) : current.click("button", name);
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.idle();
      await current.click("textbox", "Message input");
      assert.ok((await renderer.user.fill("unsent MCP draft")).ok);
      assert.ok((await renderer.user.keyboard({ key: "Home", modifiers: ["shift"] })).ok);
      await current.navigate("Profiles");
      await current.showSection("appearance");
      // Dark is the default; the Settings shell flips it with the Paper card, the compact editor with its switch.
      if (renderer.screen.queryByRole("radio", { name: "Synthryn Paper" }))
        await current.click("radio", "Synthryn Paper");
      else await current.click("switch", "Dark appearance");
      const draft = current.catalog.resolve("mcp-host", "work");
      assert.equal(draft.sections.appearance.values["theme"], "light");
      await current.navigate("Session");
      const beforeOpen = current.rpc.length;
      // Opening may refresh the workspace's prompt-command mappings (one background read per
      // reset) but never loads the editor, writes, connects or activates a server.
      const assertOpenIsInert = (from: number) => {
        const calls = current.rpc.slice(from);
        assert.deepEqual(
          calls.filter((call) => call.method !== "client.mcp.settings.get"),
          [],
        );
        assert.doesNotMatch(renderer.screen.captureText(), /Preferences loaded/u);
      };
      await current.open(keyboard);
      assertOpenIsInert(beforeOpen);
      assert.match(renderer.screen.captureText(), /not permission or a connection/u);
      assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
      await current.idle();
      current.assertInvokerFocus();
      assert.deepEqual(current.stops, []);
      await current.open(!keyboard);
      assertOpenIsInert(beforeOpen);
      await activate("Refresh");
      await renderer.screen.waitForText(/Preferences loaded/u);
      assert.doesNotMatch(renderer.screen.captureText(), /not-an-executable/u);
      if (keyboard) {
        await activate("Next server");
        await activate("Previous server");
      } else await current.click("listitem", "inert: enabled · global");
      const beforeEdit = current.effective();
      await activate("Disable preference");
      assert.deepEqual(current.effective(), beforeEdit);
      const currentSave = mountedAction(current.registry, "mcp.save");
      await currentSave(current.origin("mcp.close"));
      await current.idle();
      assert.deepEqual(
        current.effective(),
        beforeEdit,
        "a foreign node cannot invoke the current Save wrapper",
      );
      await activate("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      assert.equal(current.effective().servers["inert"]?.definition.enabled, false);
      assert.equal(current.effective().servers["inert"]?.source, "project");
      assert.deepEqual(
        current.effective().servers["inert"]?.definition.transport,
        beforeEdit.servers["inert"]?.definition.transport,
      );
      await activate("Clear override");
      await renderer.screen.waitForText(/inheritance restored/u);
      assert.equal(current.effective().servers["inert"]?.source, "global");
      assert.equal(current.effective().servers["inert"]?.definition.enabled, true);
      assert.deepEqual(current.effective().servers["unrelated"], beforeEdit.servers["unrelated"]);
      const opposite = (name: string) =>
        keyboard ? current.click("button", name) : current.enter("button", name);
      await opposite("Disable preference");
      assert.equal(current.effective().servers["inert"]?.definition.enabled, true);
      await opposite("Save");
      await renderer.screen.waitForText(/Preference saved/u);
      assert.equal(current.effective().servers["inert"]?.definition.enabled, false);
      await opposite("Clear override");
      await renderer.screen.waitForText(/inheritance restored/u);
      assert.equal(current.effective().servers["inert"]?.definition.enabled, true);
      current.hold("client.mcp.settings.get");
      // The click stays pending on the held read; Stop must still work meanwhile.
      void activate("Refresh");
      await renderer.screen.waitForText(/Loading preferences/u);
      const pendingRead = current.request();
      await activate("Stop current task");
      const stop = admitted;
      assert.deepEqual(current.stops, [[stop.identity, stop.submissionId, stop.execution]]);
      await renderer.screen.waitForText(/Stop pending/u);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.progress", {
          identity: stop.identity,
          execution: stop.execution,
          submissionId: stop.submissionId,
          profileId: "work",
          text: "Admitted MCP task continued",
        }),
      );
      await activate("Close");
      current.assertInvokerFocus();
      current.release();
      await pendingRead;
      await current.idle();
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent MCP draft",
      );
      await current.focus("textbox", "Message input");
      assert.ok((await renderer.user.type("replacement after MCP")).ok);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "replacement after MCP",
        "the original composer selection must survive modal and profile views",
      );
      assert.match(renderer.screen.captureText(), /Admitted MCP task continued/u);
      // Minimal fits the whole short transcript, so its paging buttons are disabled.
      const page = async (name: string) => {
        if (!renderer.screen.getByRole("button", { name }).node?.state.disabled)
          await current.click("button", name);
      };
      await page("Earlier entries");
      assert.match(renderer.screen.captureText(), /Retained MCP transcript/u);
      await page("Follow live tail");
      assert.match(renderer.screen.captureText(), /Admitted MCP task continued/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "replacement after MCP",
      );
      assert.deepEqual(current.catalog.resolve("mcp-host", "work"), draft);
      assert.equal(
        current.catalog.resolve("saved-observer", "work").sections.appearance.values["theme"],
        "light",
      );
      assert.deepEqual(current.publications, []);
      assert.deepEqual(current.sends, []);
      assert.ok(current.rpc.length > 0, "MCP settings RPC calls were observed");
      assert.ok(
        current.rpc.every((call) =>
          [
            "client.mcp.settings.get",
            "client.mcp.settings.set",
            "client.mcp.settings.clear",
          ].includes(call.method),
        ),
      );
    } finally {
      current.dispose();
    }
  }
});

void test("workspace MCP preferences fence stale identity and pending replies", async () => {
  for (const transition of ["profile", "session", "generation", "disconnect"] as const) {
    const current = fixture("minimal", true, detached("mcp.refresh"));
    try {
      await current.idle();
      await current.open(true);
      await current.click("button", "Refresh");
      await current.renderer.screen.waitForText(/Preferences loaded/u);
      await current.click("listitem", "inert: enabled · global");
      await current.click("button", "Disable preference");
      await current.click("button", "Save");
      await current.renderer.screen.waitForText(/Preference saved/u);
      const staleRefresh = current.retain("mcp.refresh");
      const staleClose = current.retain("mcp.close");
      const retainedActions = ["mcp.refresh", "mcp.save", "mcp.clear", "mcp.close"].map(
        (commandId) => ({ commandId, action: current.retain(commandId) }),
      );
      async function refuseRetainedInputs(): Promise<void> {
        const calls = current.rpc.length;
        const settings = current.effective();
        for (const { commandId, action } of retainedActions) {
          await dispatchRefused(action, () => [current.rpc.length, current.effective()]);
          await current.idle();
          assert.equal(
            current.rpc.length,
            calls,
            `${commandId} must refuse A's retained handler after B's identity took over`,
          );
          assert.deepEqual(current.effective(), settings);
          assert.ok(current.renderer.screen.queryByRole("dialog", { name: "MCP preferences" }));
        }
      }
      current.hold("client.mcp.settings.get");
      void current.click("button", "Refresh");
      await current.renderer.screen.waitForText(/Loading preferences/u);
      const pendingRead = current.request();
      const beforeTransition = current.rpc.length;
      if (transition === "disconnect") current.workspace.disconnect();
      else {
        const next = capture(
          transition === "profile" ? "personal" : "work",
          transition === "session" ? "replacement-session" : "session-work",
          transition === "generation" ? "2" : "1",
        );
        current.workspace.updateSnapshot(next.snapshot, next.frame, undefined, next.stop);
      }
      current.release();
      await pendingRead;
      await current.idle();
      // The new owner's prompt-command mappings may load once; stale controls issue nothing.
      const afterTransition = current.rpc.length;
      assert.ok(afterTransition - beforeTransition <= 1);
      await dispatchRefused(staleRefresh, () => current.rpc.length);
      await dispatchRefused(staleClose, () => current.rpc.length);
      await current.idle();
      assert.equal(current.rpc.length, afterTransition);
      assert.equal(
        current.renderer.screen.queryByRole("listitem", { name: "inert: disabled · project" }),
        null,
      );
      assert.ok(current.renderer.screen.queryByRole("dialog", { name: "MCP preferences" }));
      await refuseRetainedInputs();
      if (transition !== "disconnect") {
        const activate = (name: string) =>
          transition === "session" ? current.click("button", name) : current.enter("button", name);
        await activate("Refresh");
        await current.renderer.screen.waitForText(/Preferences loaded/u);
        assert.equal(
          current.rpc.length,
          afterTransition + 1,
          "current explicit read remains permitted",
        );
        await current.click("listitem", "inert: disabled · project");
        await refuseRetainedInputs();
        await activate("Enable preference");
        await activate("Save");
        await current.renderer.screen.waitForText(/Preference saved/u);
        assert.equal(current.effective().servers["inert"]?.definition.enabled, true);
        assert.equal(
          current.rpc.findLast((call) => call.method === "client.mcp.settings.set")?.params[
            "profileId"
          ],
          transition === "profile" ? "personal" : "work",
        );
        await activate("Clear override");
        await current.renderer.screen.waitForText(/inheritance restored/u);
        assert.equal(current.effective().servers["inert"]?.source, "global");
      } else assert.match(current.renderer.screen.captureText(), /Unavailable · disconnected/u);
      await current.click("button", "Close");
      assert.deepEqual(current.publications, []);
      assert.deepEqual(current.sends, []);
    } finally {
      current.dispose();
    }
  }

  const current = fixture("full", true, detached("mcp.save"));
  try {
    await current.idle();
    await current.open();
    await current.click("button", "Refresh");
    await current.renderer.screen.waitForText(/Preferences loaded/u);
    await current.click("listitem", "inert: enabled · global");
    await current.click("button", "Disable preference");
    const staleSave = current.retain("mcp.save");
    const staleClose = current.retain("mcp.close");
    const staleRefresh = current.retain("mcp.refresh");
    current.hold("client.mcp.settings.set");
    current.loseMutationResponse();
    await current.click("button", "Save");
    const pendingWrite = current.request();
    const replacement = capture("personal");
    current.workspace.updateSnapshot(
      replacement.snapshot,
      replacement.frame,
      undefined,
      replacement.stop,
    );
    await current.idle();
    await current.click("button", "Stop current task");
    assert.deepEqual(current.stops, [
      [replacement.stop.identity, replacement.stop.submissionId, replacement.stop.execution],
    ]);
    await current.renderer.screen.waitForText(/Stop pending/u);
    assert.ok((await current.renderer.user.keyboard({ key: "Escape" })).ok);
    await current.idle();
    current.assertInvokerFocus();
    await current.open();
    // Reopening may reload prompt-command mappings once; stale controls must issue nothing more.
    await current.idle();
    const afterReopen = current.rpc.length;
    await dispatchRefused(staleSave, () => current.rpc.length);
    await dispatchRefused(staleClose, () => current.rpc.length);
    await dispatchRefused(staleRefresh, () => current.rpc.length);
    await current.idle();
    assert.equal(current.rpc.length, afterReopen);
    assert.ok(current.renderer.screen.queryByRole("dialog", { name: "MCP preferences" }));
    current.release();
    await assert.rejects(pendingWrite, /synthetic response lost/u);
    await current.idle();
    assert.match(current.renderer.screen.captureText(), /Refresh to read preferences/u);
    assert.equal(current.effective().servers["inert"]?.definition.enabled, false);
    const admittedWrites = current.rpc.filter((call) => call.method === "client.mcp.settings.set");
    assert.equal(
      admittedWrites.length,
      1,
      "the old admitted preference write must not replay for B",
    );
    assert.equal(admittedWrites[0]?.params["profileId"], "work");
    await current.click("button", "Refresh");
    await current.renderer.screen.waitForText(/Preferences loaded/u);
    assert.ok(
      current.renderer.screen.queryByRole("listitem", { name: "inert: disabled · project" }),
    );
    const retained = current.retain("mcp.refresh");
    const count = current.rpc.length;
    current.dispose();
    await dispatchRefused(retained, () => [
      current.rpc.length,
      current.publications.length,
      current.sends.length,
    ]);
    assert.equal(current.rpc.length, count);
    assert.deepEqual(current.publications, []);
    assert.deepEqual(current.sends, []);
  } finally {
    current.dispose();
  }
});

void test("workspace MCP preferences remain unavailable without settings methods", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const current = fixture(mode, false);
    try {
      await current.idle();
      await current.open(mode === "minimal");
      assert.match(current.renderer.screen.captureText(), /does not support MCP settings methods/u);
      assert.equal(current.renderer.screen.queryByRole("button", { name: "Refresh" }), null);
      assert.equal(current.renderer.screen.queryByRole("button", { name: "Save" }), null);
      assert.deepEqual(current.rpc, []);
      await current.click("button", "Stop current task");
      assert.equal(current.stops.length, 1, "missing preferences must not block current-task Stop");
      if (mode === "minimal")
        assert.ok((await current.renderer.user.keyboard({ key: "Escape" })).ok);
      else await current.click("button", "Close");
      await current.idle();
      current.assertInvokerFocus();
      assert.deepEqual(current.rpc, []);
      assert.deepEqual(current.publications, []);
      assert.deepEqual(current.sends, []);
    } finally {
      current.dispose();
    }
  }
});
