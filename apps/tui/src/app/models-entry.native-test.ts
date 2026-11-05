import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import type { UIActionRegistry } from "@sytui/jsx";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import {
  baseCommandId,
  dispatchRefused,
  detached,
  dispatchStale,
  mountedAction,
  renderNodeSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { parseControlFrame } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

function capture(profileId = "work", sessionId = `session-${profileId}`, generation = "1") {
  const identity = { runtimeId: "models-runtime", historyId: "models-history", sessionId };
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
  if (replay.status !== "applied") throw new Error("invalid model browser fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    profile: { id: profileId, label: profileId },
    projection: replay.projection,
    transcript: [
      {
        id: "retained",
        kind: "assistant",
        status: "completed",
        content: "Retained model transcript",
      },
    ],
  };
  return { snapshot, frame, stop };
}

const bindings = [
  { label: "Configured A", credentialReference: "account-a", modelReference: "model-a" },
  { label: "Configured B", credentialReference: "account-b", modelReference: "model-b" },
];
const destinationB = "Configured B · account-b / model-b";

function fixture(mode: "full" | "minimal", configured = true) {
  const initial = capture();
  const clientId = "model-host";
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["work", "personal"].map((id) => [
        id,
        {
          status: "available" as const,
          // authReferences has no built-in default: a saved profile must name its bindings.
          definition: {
            id,
            displayName: id,
            revision: "1",
            sections: {
              authReferences: {
                local: { credentialReference: "account-a", modelReference: "model-a" },
              },
            },
          },
        },
      ]),
    ),
    schemas: {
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
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: { credentialReference: "account-a", modelReference: "model-a" },
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: {
      credential: new Set(["account-a", "account-b"]),
      model: new Set(["model-a", "model-b"]),
    },
  });
  const base = createProfileEditorPeer(catalog, clientId);
  const rpc: { method: string; params: unknown }[] = [];
  const publications: string[] = [];
  const sends: Uint8Array[] = [];
  const stops: unknown[][] = [];
  let heldMethod: string | undefined;
  let releaseHeld: (() => void) | undefined;
  let loseMutation = false;
  let expectedSelectionProfile = "work";
  function view(profileId: string) {
    base.openDraft(profileId);
    return {
      profile: base.resolveDraft(profileId),
      draftName: base.getDraftName?.(profileId) ?? profileId,
      hasUnsavedChanges: base.hasUnsavedChanges(profileId),
      authReferencesSourceKind: "none",
      authReferencesFollowSourceId: null,
      appearanceSourceKind: "none",
      appearanceFollowSourceId: null,
      pluginConfigurationSourceKind: "none",
      pluginConfigurationFollowSourceId: null,
      instructionsSourceKind: "none",
      instructionsFollowSourceId: null,
    };
  }
  const remote = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected model request");
      const params = Object.fromEntries(Object.entries(request.params ?? {}));
      rpc.push({ method: request.method, params });
      let result: unknown;
      if (request.method === "client.profile.providerBindings.list") {
        assert.deepEqual(params, {});
        result = { bindings };
      } else if (request.method === "client.provider.models.list") {
        assert.deepEqual(params, { credentialReference: "account-b", modelReference: "model-b" });
        result = {
          ...params,
          status: "reported",
          capabilities: "unknown",
          modelIds: ["reported-one", "reported-two"],
        };
      } else if (request.method === "client.profile.authReferences.select") {
        const profileId = expectedSelectionProfile;
        assert.deepEqual(params, {
          profileId,
          credentialReference: "account-b",
          modelReference: "model-b",
        });
        const draft =
          catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
        catalog.updateDraft(clientId, profileId, {
          ...draft.sections,
          authReferences: {
            local: { credentialReference: "account-b", modelReference: "model-b" },
          },
        });
        result = view(profileId);
      } else {
        assert.equal(request.method, "client.profile.open");
        const profileId = params["profileId"];
        assert.ok(typeof profileId === "string");
        result = view(profileId);
      }
      if (heldMethod === request.method) {
        heldMethod = undefined;
        await new Promise<void>((resolve) => {
          releaseHeld = resolve;
        });
      }
      if (request.method === "client.profile.authReferences.select" && loseMutation)
        throw new Error("synthetic response lost after destination mutation");
      const json = parseControlFrame(new TextEncoder().encode(`${JSON.stringify(result)}\n`));
      return encodeRpcResponse(request.id, { result: json.value });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  let latestSelectionRequest: ReturnType<typeof remote.selectProviderBinding> | undefined;
  const profiles = [
    { id: "work", label: "work", revision: "1" },
    { id: "personal", label: "personal", revision: "1" },
  ];
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    initialStopTarget: initial.stop,
    presentationMode: mode,
    profilePeer: {
      ...base,
      ...(configured
        ? {
            listProviderBindings: remote.listProviderBindings.bind(remote),
            selectProviderBinding(
              profileId: string,
              credentialReference: string,
              modelReference: string,
            ) {
              const request = remote.selectProviderBinding(
                profileId,
                credentialReference,
                modelReference,
              );
              latestSelectionRequest = request;
              return request;
            },
            ...(remote.listReportedModels
              ? { listReportedModels: remote.listReportedModels.bind(remote) }
              : {}),
            loadDraft: remote.loadDraft.bind(remote),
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
          providerLabel: "Configured",
        };
      },
      saveDraft: (id) => {
        publications.push(`save:${id}`);
        return base.saveDraft(id);
      },
      saveProfileEditor: (id, guard) => {
        publications.push(`save:${id}`);
        if (!base.saveProfileEditor) throw new Error("guarded save unavailable");
        return base.saveProfileEditor(id, guard);
      },
      saveDraftAsCopy: (id, name) => {
        publications.push(`copy:${id}`);
        return base.saveDraftAsCopy(id, name);
      },
    },
    sendFrame: async (frame) => {
      sends.push(frame.slice());
    },
    requestResync: (reason) => {
      throw new Error(`unexpected model resync: ${reason}`);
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
  let renderer: ComponentTestRenderer;
  let registry: UIActionRegistry;
  try {
    ({ renderer, registry } = renderNodeSpied(
      createElement(workspace.Frame),
      {
        viewport: { columns: 140, rows: 56 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      },
      // A held read must not stall the renderer's serialized dispatch queue; others stay awaited.
      (commandId, handler) => {
        const detach = detached(
          "models.inspect",
          "models.use",
          "models.refresh",
        )(commandId, handler);
        return (input) => (heldMethod === undefined ? handler(input) : detach(input));
      },
    ));
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  const idle = () => renderer.user.idle();
  async function click(role: "button" | "textbox" | "listitem" | "option", name: string) {
    const result = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
    assert.ok(result.ok);
    assert.equal(result.value.pointer?.activated, true);
    await idle();
  }
  // The settings nav entry shares its name with the top bar's Profiles button; it is the one
  // inside the nav column.
  async function openProfilesSection() {
    const nodes = renderer.accessibility.nodes.filter(
      (node) =>
        node.role === "button" && node.name === "Profiles" && (node.bounds?.column ?? 99) < 26,
    );
    assert.equal(nodes.length, 1, "one Profiles entry in the settings nav");
    const node = nodes[0];
    assert.ok(node);
    const result = await renderer.user.clickTarget({
      nodeId: node.id,
      role: node.role,
      name: node.name,
      text: "Profiles",
      node,
    });
    assert.ok(result.ok);
    await idle();
  }
  // A control the editor already disables must stay inert when pressed.
  async function pressUnavailable(role: "button", name: string) {
    const target = renderer.screen.getByRole(role, { name });
    assert.equal(target.node?.state.disabled, true, `${name} must be unavailable`);
    const result = await renderer.user.clickTarget(target);
    assert.ok(result.ok);
    await idle();
  }
  async function focus(role: "button" | "textbox" | "listitem", name: string) {
    for (let step = 0; step < 32; step++) {
      const target = renderer.screen.getByRole(role, { name });
      if (renderer.screen.queryFocused() === target.nodeId) break;
      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    }
    assert.equal(renderer.screen.queryFocused(), renderer.screen.getByRole(role, { name }).nodeId);
  }
  async function enter(role: "button" | "listitem", name: string) {
    await focus(role, name);
    assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
    await idle();
  }
  // Minimal has no Search button; Ctrl+P opens the palette.
  async function openSearch(keyboard = false) {
    if (mode === "minimal") {
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      await idle();
    } else if (keyboard) await enter("button", "Search");
    else await click("button", "Search");
  }
  // Minimal has no Profiles button; the palette command is the entry.
  async function openProfiles() {
    if (mode === "minimal") {
      await workspace.actions["workspace.profiles"]?.();
      await idle();
    } else await click("button", "Profiles");
  }
  async function searchCommands() {
    await openSearch();
    await click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill("@commands Model destinations")).ok);
    await idle();
  }
  async function open(keyboard = false) {
    if (keyboard) {
      await openSearch(true);
      await focus("textbox", "Scoped search");
      assert.ok((await renderer.user.fill("@commands Model destinations")).ok);
      await idle();
      await enter("listitem", "Model destinations");
    } else {
      await searchCommands();
      await click("listitem", "Model destinations");
    }
    assert.ok(renderer.screen.queryByRole("button", { name: "Refresh configured destinations" }));
  }
  function origin(commandId: string): UIActionContext {
    const target = renderer.output.interaction.commandTargets.find(
      (item) => baseCommandId(item.semanticCommandId) === commandId,
    );
    assert.ok(target);
    return {
      commandId: target.semanticCommandId,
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
    pressUnavailable,
    openProfilesSection,
    openProfiles,
    focus,
    enter,
    open,
    searchCommands,
    retain,
    origin,
    expectSelectionProfile(profileId: string) {
      expectedSelectionProfile = profileId;
    },
    hold(method: string) {
      heldMethod = method;
    },
    loseSelectionResponse() {
      loseMutation = true;
    },
    selectionRequest() {
      assert.ok(latestSelectionRequest);
      return latestSelectionRequest;
    },
    release() {
      assert.ok(releaseHeld);
      const release = releaseHeld;
      releaseHeld = undefined;
      release();
    },
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
        releaseHeld?.();
        releaseHeld = undefined;
      }
    },
  };
}

void test("workspace model browser preserves active work and destination drafts", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const current = fixture(mode);
    const { renderer, workspace } = current;
    const keyboard = mode === "minimal";
    const activate = (name: string) =>
      keyboard ? current.enter("button", name) : current.click("button", name);
    try {
      await current.idle();
      await current.click("textbox", "Message input");
      assert.ok((await renderer.user.fill("unsent destination draft")).ok);
      await current.idle();
      const beforeOpen = current.rpc.length;
      await current.open(keyboard);
      assert.equal(
        current.rpc.length,
        beforeOpen,
        "opening the browser must not request provider data",
      );
      assert.match(renderer.screen.captureText(), /Escape closes this browser/u);
      assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
      await current.idle();
      if (!keyboard)
        assert.equal(
          renderer.screen.queryFocused(),
          renderer.screen.getByRole("button", { name: "Search" }).nodeId,
        );
      assert.equal(
        current.stops.length,
        0,
        "Escape dismisses the browser before cancelling a task",
      );
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent destination draft",
      );
      await current.openProfiles();
      await current.click("button", "Close editor");
      const beforeReopen = current.rpc.length;
      await current.open(keyboard);
      assert.equal(
        current.rpc.length,
        beforeReopen,
        "reopening through search must not recreate and read an editor",
      );
      await activate("Refresh configured destinations");
      if (keyboard) await activate("Next destination");
      else await current.click("listitem", destinationB);
      await activate("Inspect reported identifiers");
      await current.click("textbox", "Search reported identifiers");
      assert.ok((await renderer.user.fill("two")).ok);
      await current.idle();
      assert.equal(renderer.screen.queryByText("reported-one"), null);
      assert.ok(renderer.screen.queryByText("reported-two"));
      assert.equal(current.publications.length, 0);
      const currentUse = mountedAction(current.registry, "models.use");
      const beforeForeignUse = current.rpc.length;
      await currentUse(current.origin("models.refresh"));
      await current.idle();
      assert.equal(
        current.rpc.length,
        beforeForeignUse,
        "a foreign control must not invoke the current Use handler",
      );
      await activate("Use destination in draft");
      assert.equal(
        current.catalog.resolve("model-host", "work").sections.authReferences.values[
          "modelReference"
        ],
        "model-b",
      );
      assert.equal(
        current.catalog.resolve("saved-observer", "work").sections.authReferences.values[
          "modelReference"
        ],
        "model-a",
      );
      assert.deepEqual(current.publications, []);
      current.hold("client.provider.models.list");
      await activate("Inspect reported identifiers");
      const stopTarget = structuredClone(current.initial.stop);
      await activate("Stop current task");
      assert.deepEqual(current.stops, [
        [stopTarget.identity, stopTarget.submissionId, stopTarget.execution],
      ]);
      assert.ok(renderer.screen.queryByText("Stop pending"));
      assert.ok(renderer.screen.queryByRole("button", { name: "Close" }));
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.progress", {
          identity: stopTarget.identity,
          execution: stopTarget.execution,
          submissionId: stopTarget.submissionId,
          profileId: "work",
          text: "Admitted task continued",
        }),
      );
      await activate("Close");
      if (!keyboard)
        assert.equal(
          renderer.screen.queryFocused(),
          renderer.screen.getByRole("button", { name: "Search" }).nodeId,
        );
      current.release();
      await current.idle();
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent destination draft",
      );
      assert.match(renderer.screen.captureText(), /Retained model transcript/u);
      assert.match(renderer.screen.captureText(), /Admitted task continued/u);
      await current.openProfiles();
      await current.click("button", "Save ALL profile changes");
      assert.deepEqual(current.publications, ["save:work"]);
      assert.equal(
        current.catalog.resolve("saved-observer", "work").sections.authReferences.values[
          "modelReference"
        ],
        "model-b",
      );
      assert.deepEqual(current.sends, []);
    } finally {
      current.dispose();
    }
  }
});

void test("workspace model browser fences stale context and holds uncertain draft publication", async () => {
  const current = fixture("full");
  const { renderer } = current;
  try {
    await current.idle();
    await current.open();
    await current.click("button", "Refresh configured destinations");
    await current.click("listitem", destinationB);
    const staleUse = current.retain("models.use");
    current.hold("client.profile.authReferences.select");
    current.loseSelectionResponse();
    await current.click("button", "Use destination in draft");
    const heldSelection = current.selectionRequest();
    await current.click("button", "Close");
    await current.openProfiles();
    await current.openProfilesSection();
    assert.match(renderer.screen.captureText(), /Destination update pending/u);
    await current.pressUnavailable("button", "Save ALL profile changes");
    await current.click("textbox", "New profile name");
    assert.ok((await renderer.user.fill("Destination copy")).ok);
    await current.idle();
    await current.pressUnavailable("button", "Save as copy");
    await current.click("button", "Close editor");
    // Closing is refused outright, so no save-and-close prompt can reach the peer.
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }), null);
    assert.ok(renderer.screen.getByRole("button", { name: "Close editor" }));
    assert.match(renderer.screen.captureText(), /Destination update pending/u);
    assert.deepEqual(
      current.publications,
      [],
      "all actual publication entry points must stop before the peer",
    );
    current.release();
    await assert.rejects(heldSelection, /synthetic response lost after destination mutation/u);
    assert.ok((await current.idle()).ok);
    assert.match(renderer.screen.captureText(), /Destination draft outcome unknown/u);
    await dispatchRefused(staleUse, () => [current.rpc.length, current.publications.length]);
    await current.idle();
    assert.equal(
      current.rpc.filter((call) => call.method === "client.profile.authReferences.select").length,
      1,
    );
    await current.click("button", "Saved profiles");
    await current.click("option", "personal");
    await current.click("button", "Save ALL profile changes");
    assert.deepEqual(
      current.publications,
      ["save:personal"],
      "an unrelated profile remains publishable",
    );
    // A saved draft completes the editor; reopen it before switching profiles.
    await current.click("button", "Open profile editor");
    await current.click("button", "Saved profiles");
    await current.click("option", "work");
    await current.pressUnavailable("button", "Save ALL profile changes");
    assert.deepEqual(
      current.publications,
      ["save:personal"],
      "editor/profile recreation does not clear uncertainty",
    );
    await current.click("button", "Recover destination draft");
    await current.click("button", "Read back draft");
    assert.ok(renderer.screen.queryByText(/Draft read back/u));
    await current.click("button", "Close");
    await current.openProfiles();
    await current.click("button", "Save ALL profile changes");
    await current.click("button", "Open profile editor");
    await current.click("textbox", "New profile name");
    assert.ok((await renderer.user.fill("Recovered destination copy")).ok);
    await current.idle();
    await current.click("button", "Save as copy");
    assert.deepEqual(current.publications, ["save:personal", "save:work", "copy:work"]);
    assert.deepEqual(current.sends, []);
  } finally {
    current.dispose();
  }

  for (const transition of ["profile", "session", "generation", "disconnect"] as const) {
    const changed = fixture("minimal");
    try {
      await changed.idle();
      await changed.open();
      await changed.click("button", "Refresh configured destinations");
      await changed.click("listitem", destinationB);
      const retained = ["models.use", "models.refresh", "models.close"].map((commandId) => ({
        commandId,
        action: mountedAction(changed.registry, commandId),
        input: changed.origin(commandId),
      }));
      const staleRefresh = changed.retain("models.refresh");
      changed.hold("client.profile.providerBindings.list");
      await changed.click("button", "Refresh configured destinations");
      const count = changed.rpc.length;
      if (transition === "disconnect") changed.workspace.disconnect();
      else {
        const next = capture(
          transition === "profile" ? "personal" : "work",
          transition === "generation" ? "session-work" : "replacement-session",
          transition === "generation" ? "2" : "1",
        );
        changed.workspace.updateSnapshot(next.snapshot, next.frame, undefined, next.stop);
      }
      for (const { action, input } of retained)
        await dispatchRefused(
          () => action(input),
          () => changed.rpc.length,
        );
      assert.equal(
        changed.rpc.length,
        count,
        "pre-render origins must not send in the new context",
      );
      assert.equal(
        changed.catalog.resolve("model-host", transition === "profile" ? "personal" : "work")
          .sections.authReferences.values["modelReference"],
        "model-a",
      );
      changed.release();
      await changed.idle();
      assert.ok(changed.renderer.screen.queryByRole("button", { name: "Close" }));
      await dispatchRefused(staleRefresh, () => changed.rpc.length);
      await changed.idle();
      assert.equal(changed.rpc.length, count, "stale context must not send or automatically retry");
      assert.equal(changed.renderer.screen.queryByRole("listitem", { name: destinationB }), null);
      if (transition !== "disconnect") {
        const profileId = transition === "profile" ? "personal" : "work";
        changed.expectSelectionProfile(profileId);
        await changed.enter("button", "Refresh configured destinations");
        await changed.click("listitem", destinationB);
        const beforeRetained = changed.rpc.length;
        for (const { commandId, action, input } of retained) {
          // The identity-bound Use control of the old context is gone: the root refuses it.
          if (commandId === "models.use") await dispatchStale(() => action(input));
          else
            await dispatchRefused(
              () => action(input),
              () => changed.rpc.length,
            );
          await changed.idle();
        }
        assert.equal(
          changed.rpc.length,
          beforeRetained,
          "old origins cannot invoke current wrappers",
        );
        assert.equal(
          changed.catalog.resolve("model-host", profileId).sections.authReferences.values[
            "modelReference"
          ],
          "model-a",
        );
        assert.ok(changed.renderer.screen.queryByRole("button", { name: "Close" }));
        if (transition === "session") await changed.click("button", "Use destination in draft");
        else await changed.enter("button", "Use destination in draft");
        assert.deepEqual(changed.rpc.slice(beforeRetained), [
          {
            method: "client.profile.authReferences.select",
            params: { profileId, credentialReference: "account-b", modelReference: "model-b" },
          },
        ]);
        assert.equal(
          changed.catalog.resolve("model-host", profileId).sections.authReferences.values[
            "modelReference"
          ],
          "model-b",
        );
      }
      await changed.click("button", "Close");
      assert.deepEqual(changed.publications, []);
      assert.deepEqual(changed.sends, []);
    } finally {
      changed.dispose();
    }
  }
});

void test("workspace model browser remains unavailable without configured provider methods", async () => {
  const current = fixture("minimal", false);
  try {
    await current.idle();
    await current.searchCommands();
    assert.equal(
      current.renderer.screen.queryByRole("listitem", { name: "Model destinations" }),
      null,
    );
    await current.workspace.actions["workspace.models"]?.();
    await current.idle();
    assert.equal(
      current.renderer.screen.queryByRole("button", { name: "Refresh configured destinations" }),
      null,
    );
    assert.deepEqual(current.rpc, []);
    assert.deepEqual(current.publications, []);
    assert.deepEqual(current.sends, []);
  } finally {
    current.dispose();
  }
});
