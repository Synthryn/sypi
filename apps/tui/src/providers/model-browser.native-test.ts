import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { Button, RichText, Stack } from "@sytui/react";
import { jsx } from "@sytui/react/jsx-runtime";
import type { UIActionContext } from "sytui";
import {
  baseCommandId,
  dispatchRefused,
  liveCommandId,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { renderView, withInvoker } from "../../../../tests/helpers/react-view.ts";
import type { EmbeddableView } from "../presentation/react-bridge.tsx";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  createModelBrowser,
  type ModelBrowserContext,
  type ModelDraftState,
} from "./model-browser.tsx";

const invokerId = "model-browser-opener";

function withOpener(view: EmbeddableView): EmbeddableView {
  return withInvoker(view, {
    id: invokerId,
    label: "Open model destinations",
    commandId: "test.open",
  });
}

function describeFocusWitness(value: unknown): string {
  return inspect(value, {
    depth: 5,
    maxArrayLength: 24,
    maxStringLength: 256,
    customInspect: false,
  });
}

function draftView(profileId: string, draftDestination: string, credentialReference = "account-a") {
  const section = { values: {}, provenance: {} };
  return {
    profile: {
      profileId,
      warnings: [],
      sections: {
        authReferences: {
          values: { credentialReference, modelReference: draftDestination },
          provenance: {},
        },
        appearance: section,
        permissionRequests: section,
        pluginConfiguration: section,
        instructions: section,
      },
    },
    authReferencesSourceKind: "none",
    authReferencesFollowSourceId: null,
    appearanceSourceKind: "none",
    appearanceFollowSourceId: null,
    pluginConfigurationSourceKind: "none",
    pluginConfigurationFollowSourceId: null,
    instructionsSourceKind: "none",
    instructionsFollowSourceId: null,
    draftName: "Working profile",
    hasUnsavedChanges: true,
  };
}

void test("user browses reported model identifiers without changing admitted destination", async () => {
  const calls: string[] = [];
  let live: ModelBrowserContext = {
    profileId: "profile-a",
    sessionId: "session-a",
    generation: 1,
    open: true,
    connected: true,
  };
  let fail = false;
  let loseMutationResponse = false;
  let draftDestination = "configured-a";
  let pending: (() => void) | undefined;
  let hold = false;
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected request");
      calls.push(request.method);
      if (fail) throw new Error("credential-secret-must-not-be-shown");
      if (hold)
        await new Promise<void>((resolve) => {
          pending = resolve;
        });
      if (request.method === "client.profile.providerBindings.list")
        return encodeRpcResponse(request.id, {
          result: {
            bindings: [
              {
                label: "Configured account",
                credentialReference: "account-a",
                modelReference: "configured-a",
              },
            ],
          },
        });
      if (request.method === "client.profile.authReferences.select") {
        assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
          profileId: live.profileId,
          credentialReference: "account-a",
          modelReference: "configured-a",
        });
        draftDestination = "configured-a";
        if (loseMutationResponse) throw new Error("credential-secret-response-lost-after-mutation");
        return encodeRpcResponse(request.id, {
          result: draftView(live.profileId, draftDestination),
        });
      }
      if (request.method === "client.profile.open")
        return encodeRpcResponse(request.id, {
          result: draftView(live.profileId, draftDestination),
        });
      assert.equal(request.method, "client.provider.models.list");
      assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
        credentialReference: "account-a",
        modelReference: "configured-a",
      });
      return encodeRpcResponse(request.id, {
        result: {
          credentialReference: "account-a",
          modelReference: "configured-a",
          status: "reported",
          capabilities: "unknown",
          modelIds: ["reported-one", "reported-two"],
        },
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const draftState: ModelDraftState = { unknownDrafts: new Set(), pendingDrafts: new Set() };
  function makeBrowser() {
    return createModelBrowser(
      peer,
      () => live,
      () => {
        live = { ...live, open: false };
      },
      invokerId,
      draftState,
    );
  }
  let browser = makeBrowser();
  function makeRenderer() {
    return renderViewSpied(withOpener(browser.source), {
      viewport: { columns: 100, rows: 36 },
    });
  }
  let { renderer, registry } = makeRenderer();
  function dispose() {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      browser.dispose();
    }
  }
  function recreate() {
    dispose();
    browser = makeBrowser();
    ({ renderer, registry } = makeRenderer());
  }
  function getAction(name: string) {
    return mountedAction(registry, name);
  }
  async function invokeAction(name: string) {
    // While a draft is held the browser mounts no Use control: nothing can be invoked.
    if (name === "models.use" && !registry.getHandler(liveCommandId(registry, name))) return;
    // A row is selected by its native control: an owned row action needs the activating input.
    if (name !== "models.binding.0") return getAction(name)();
    const row = renderer.screen.getByRole("listitem", {
      name: "Configured account · account-a / configured-a",
    });
    assert.equal((await renderer.user.clickTarget(row)).ok, true);
  }
  function releasePending() {
    const continuation = pending;
    assert.ok(continuation);
    continuation();
  }
  async function click(name: string) {
    const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.equal(result.ok, true);
    await renderer.user.idle();
  }
  try {
    assert.deepEqual(calls, []);
    await click("Refresh configured destinations");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", {
            name: "Configured account · account-a / configured-a",
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    await click("Inspect reported identifiers");
    assert.ok(renderer.screen.queryByText("reported-one"));
    assert.ok(renderer.screen.queryByText(/capabilities unknown/));
    const focused = await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "Search reported identifiers" }),
    );
    assert.equal(focused.ok, true);
    assert.equal((await renderer.user.fill("two")).ok, true);
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByText("reported-one"), null);
    assert.ok(renderer.screen.queryByText("reported-two"));
    const retainedOrigins = [
      "models.use",
      "models.refresh",
      "models.close",
      "models.binding.0",
    ].map((commandId) => {
      const target = renderer.output.interaction.commandTargets.find(
        (item) => baseCommandId(item.semanticCommandId) === commandId,
      );
      assert.ok(target);
      return {
        commandId,
        nodeId: String(target.nodeId),
        handler: mountedAction(registry, commandId),
      };
    });
    // Refresh and Close act on the current context; the identity-bound commands must not.
    const identityBound = retainedOrigins.filter(({ commandId }) =>
      ["models.use", "models.binding.0"].includes(commandId),
    );
    // Context changes before dispatch must not send the previously highlighted account.
    const beforeSwitch = calls.length;
    live = { ...live, profileId: "profile-before-dispatch", generation: 2 };
    for (const retained of identityBound)
      await dispatchRefused(retained.handler, () => calls.length);
    assert.equal(
      calls.length,
      beforeSwitch,
      "context changes expire exposed actions before the next render",
    );
    await browser.inspect();
    assert.equal(calls.length, beforeSwitch);
    await browser.refreshBindings();
    await renderer.user.idle();
    await invokeAction("models.binding.0");
    await renderer.user.idle();
    const beforeRetained = calls.length;
    for (const retained of identityBound)
      await dispatchRefused(retained.handler, () => calls.length);
    assert.equal(
      calls.length,
      beforeRetained,
      "a replacement context must not register the previous context's controls",
    );
    const beforeKeyboardUse = calls.length;
    for (let step = 0; step < 12; step++) {
      const target = renderer.screen.getByRole("button", { name: "Use destination in draft" });
      if (renderer.screen.queryFocused() === target.nodeId) break;
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    }
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", {
        name: "Use destination in draft",
      }).nodeId,
    );
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(calls.slice(beforeKeyboardUse), ["client.profile.authReferences.select"]);
    assert.equal(browser.canPublishDraft(live.profileId), true);
    draftDestination = "previous-draft-destination";
    loseMutationResponse = true;
    await click("Use destination in draft");
    assert.equal(draftDestination, "configured-a");
    assert.equal(browser.canPublishDraft(live.profileId), false);
    assert.ok(renderer.screen.queryByText(/selection and Save held/));
    assert.equal(renderer.screen.queryByText(/credential-secret/), null);
    const oldBindingAction = getAction("models.binding.0");
    const reopeningCalls = calls.length;
    await click("Close");
    assert.equal(live.open, false);
    await dispatchRefused(oldBindingAction, () => calls.length);
    assert.equal(calls.length, reopeningCalls);
    live = { ...live, open: true };
    recreate();
    assert.equal(browser.canPublishDraft(live.profileId), false);
    for (let iteration = 0; iteration < 2; iteration++) {
      browser.close();
      live = { ...live, open: true };
      browser.reopen();
      await renderer.user.idle();
      await dispatchRefused(oldBindingAction, () => calls.length);
      assert.equal(browser.canPublishDraft(live.profileId), false);
      assert.equal(calls.length, reopeningCalls);
    }
    const heldCalls = calls.length;
    await invokeAction("models.use");
    assert.equal(calls.length, heldCalls);
    fail = true;
    await browser.recoverDraft();
    assert.equal(browser.canPublishDraft(live.profileId), false);
    fail = false;
    loseMutationResponse = false;
    await click("Read back draft");
    assert.equal(browser.canPublishDraft(live.profileId), true);
    await browser.refreshBindings();
    await renderer.user.idle();
    await invokeAction("models.binding.0");
    await renderer.user.idle();
    hold = true;
    pending = undefined;
    const disposedUse = getAction("models.use");
    const mutating = disposedUse();
    assert.ok(pending);
    const pendingCalls = calls.length;
    // Holding the draft unmounts the Use control; the handler captured before it must stay refused.
    recreate();
    assert.equal(browser.canPublishDraft(live.profileId), false);
    assert.equal(draftState.unknownDrafts.has(live.profileId), true);
    assert.equal(draftState.pendingDrafts.has(live.profileId), true);
    await dispatchRefused(disposedUse, () => [calls.length, draftState.pendingDrafts.size]);
    hold = false;
    await browser.refreshBindings();
    await renderer.user.idle();
    await invokeAction("models.binding.0");
    await renderer.user.idle();
    const pendingSelectionCalls = calls.length;
    await invokeAction("models.use");
    await browser.recoverDraft();
    assert.equal(calls.length, pendingSelectionCalls);
    assert.deepEqual(calls.slice(pendingCalls), [
      "client.profile.providerBindings.list",
      "client.profile.open",
    ]);
    releasePending();
    await dispatchRefused(
      () => mutating,
      () => [calls.length, draftDestination],
    );
    assert.equal(browser.canPublishDraft(live.profileId), false);
    assert.equal(draftState.pendingDrafts.has(live.profileId), false);
    hold = false;
    const beforeReadback = calls.length;
    await browser.recoverDraft();
    assert.deepEqual(calls.slice(beforeReadback), ["client.profile.open"]);
    assert.equal(browser.canPublishDraft(live.profileId), true);
    await browser.refreshBindings();
    await renderer.user.idle();
    await invokeAction("models.binding.0");
    await renderer.user.idle();
    hold = true;
    pending = undefined;
    const reading = browser.inspect();
    assert.ok(pending);
    live = { ...live, profileId: "profile-b", sessionId: "session-b", generation: 2 };
    browser.refresh();
    releasePending();
    await reading;
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByText("reported-two"), null);
    hold = false;
    fail = true;
    await browser.refreshBindings();
    await renderer.user.idle();
    assert.ok(renderer.screen.queryByText("Destination request failed · details withheld"));
    assert.equal(renderer.screen.queryByText(/credential-secret/), null);
    live = { ...live, connected: false };
    browser.refresh();
    const count = calls.length;
    await browser.refreshBindings();
    assert.equal(calls.length, count);
    assert.ok(
      calls.every(
        (method) =>
          method === "client.profile.providerBindings.list" ||
          method === "client.provider.models.list" ||
          method === "client.profile.authReferences.select" ||
          method === "client.profile.open",
      ),
    );
    assert.equal((await renderer.user.keyboard("Escape")).ok, true);
    await renderer.user.idle();
    assert.equal(live.open, false);
  } finally {
    dispose();
  }

  const unsupportedPeer = { ...peer };
  delete unsupportedPeer.listReportedModels;
  const unsupported = createModelBrowser(
    unsupportedPeer,
    () => ({ ...live, open: true, connected: true }),
    () => {},
    invokerId,
  );
  const unsupportedRenderer = renderView(withOpener(unsupported.source), {
    viewport: { columns: 100, rows: 36 },
  });
  try {
    const count = calls.length;
    await unsupported.inspect();
    await unsupportedRenderer.user.idle();
    assert.equal(calls.length, count);
    assert.ok(unsupportedRenderer.screen.queryByText("Reported identifiers unavailable"));
  } finally {
    try {
      assert.equal(unsupportedRenderer.dispose().ok, true);
    } finally {
      unsupported.dispose();
    }
  }
  const afterDispose = calls.length;
  unsupported.reopen();
  await unsupported.refreshBindings();
  assert.equal(calls.length, afterDispose);
});

void test("configured model destinations preserve complete long identities through native selection", async () => {
  const credentialReference = "a".repeat(100);
  const modelReference = "m".repeat(100);
  const label = "L".repeat(100);
  const reportedId = "reported-" + "r".repeat(100);
  const calls: string[] = [];
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected request");
      calls.push(request.method);
      if (request.method === "client.profile.providerBindings.list")
        return encodeRpcResponse(request.id, {
          result: { bindings: [{ label, credentialReference, modelReference }] },
        });
      if (request.method === "client.profile.open")
        return encodeRpcResponse(request.id, {
          result: draftView("profile-long", modelReference, credentialReference),
        });
      if (request.method === "client.provider.models.list") {
        assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
          credentialReference,
          modelReference,
        });
        return encodeRpcResponse(request.id, {
          result: {
            credentialReference,
            modelReference,
            status: "reported",
            capabilities: "unknown",
            modelIds: [reportedId, "other-reported-id"],
          },
        });
      }
      assert.equal(request.method, "client.profile.authReferences.select");
      assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
        profileId: "profile-long",
        credentialReference,
        modelReference,
      });
      return encodeRpcResponse(request.id, {
        result: draftView("profile-long", modelReference, credentialReference),
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const browser = createModelBrowser(
    peer,
    () => ({
      profileId: "profile-long",
      sessionId: "session-long",
      generation: 1,
      open: true,
      connected: true,
    }),
    () => {},
    invokerId,
  );
  const renderer = renderView(withOpener(browser.source), {
    viewport: { columns: 100, rows: 36 },
  });
  async function clickButton(name: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      true,
    );
    await renderer.user.idle();
  }
  try {
    await clickButton("Refresh configured destinations");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", {
            name: `${"L".repeat(9)}…${"L".repeat(9)} · ${"a".repeat(9)}…${"a".repeat(9)} / ${"m".repeat(9)}…${"m".repeat(9)}`,
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    const rows = renderer.screen.captureText().split("\n");
    const start = rows.findIndex((row) => row.includes("Selected destination:"));
    assert.ok(start >= 0, "selected destination disclosure is not visible");
    const end = rows.findIndex(
      (row, index) => index > start && row.includes("Use destination in draft"),
    );
    assert.ok(end > start, "selected destination disclosure has no visible end control");
    const disclosure = rows
      .slice(start, end)
      .map((row) => row.replace(/^[ \t]+|[ \t]+$/gu, ""))
      .join("");
    let offset = 0;
    for (const value of [label, credentialReference, modelReference]) {
      const index = disclosure.indexOf(value, offset);
      assert.ok(index >= offset, "complete destination identity is not visible in order");
      offset = index + value.length;
    }
    await clickButton("Inspect reported identifiers");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", {
            name: "Search reported identifiers",
          }),
        )
      ).ok,
      true,
    );
    assert.equal((await renderer.user.fill("reported-r")).ok, true);
    await renderer.user.idle();
    const reportedRows = renderer.screen.captureText().split("\n");
    const reportedStart = reportedRows.findIndex((row) =>
      row.includes("Reported identifiers (not selectable)"),
    );
    assert.ok(reportedStart >= 0, "reported identifiers heading is not visible");
    const reportedEnd = reportedRows.findIndex(
      (row, index) =>
        index > reportedStart && row.includes("Pricing and account entitlement unknown"),
    );
    assert.ok(reportedEnd > reportedStart, "reported identifiers have no visible end notice");
    const reportedDisclosure = reportedRows
      .slice(reportedStart + 1, reportedEnd)
      .map((row) => row.replace(/^[ \t]+|[ \t]+$/gu, ""))
      .join("");
    assert.ok(
      reportedDisclosure.includes(reportedId),
      "complete reported identifier is not visible",
    );
    assert.equal(renderer.screen.queryByText("other-reported-id"), null);
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
      "client.profile.open",
      "client.provider.models.list",
    ]);
    await clickButton("Use destination in draft");
    assert.equal(browser.canPublishDraft("profile-long"), true);
    assert.ok(renderer.screen.queryByText(/Destination in temporary draft/));
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
      "client.profile.open",
      "client.provider.models.list",
      "client.profile.authReferences.select",
    ]);
    await clickButton("Close");
    assert.equal(renderer.screen.queryByRole("button", { name: "Close" }), null);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      browser.dispose();
    }
  }
});

void test("wide configured destinations remain selectable after inspecting reported identifiers", async () => {
  const first = {
    label: "First destination",
    credentialReference: "account-first",
    modelReference: "configured-first",
  };
  const second = {
    label: "Second destination",
    credentialReference: "account-second",
    modelReference: "configured-second",
  };
  const calls: string[] = [];
  let selections = 0;
  let open = true;
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected request");
      calls.push(request.method);
      if (request.method === "client.profile.providerBindings.list")
        return encodeRpcResponse(request.id, { result: { bindings: [first, second] } });
      if (request.method === "client.profile.open")
        return encodeRpcResponse(request.id, {
          result: draftView("profile-wide-search", first.modelReference, first.credentialReference),
        });
      if (request.method === "client.provider.models.list") {
        assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
          credentialReference: first.credentialReference,
          modelReference: first.modelReference,
        });
        return encodeRpcResponse(request.id, {
          result: {
            credentialReference: first.credentialReference,
            modelReference: first.modelReference,
            status: "reported",
            capabilities: "unknown",
            modelIds: ["reported-first"],
          },
        });
      }
      assert.equal(request.method, "client.profile.authReferences.select");
      selections++;
      assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
        profileId: "profile-wide-search",
        credentialReference: second.credentialReference,
        modelReference: second.modelReference,
      });
      return encodeRpcResponse(request.id, {
        result: draftView("profile-wide-search", second.modelReference, second.credentialReference),
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const browser = createModelBrowser(
    peer,
    () => ({
      profileId: "profile-wide-search",
      sessionId: "session-wide-search",
      generation: 1,
      open,
      connected: true,
    }),
    () => {
      open = false;
    },
    invokerId,
  );
  const renderer = renderView(withOpener(browser.source), {
    viewport: { columns: 100, rows: 36 },
  });
  async function clickButton(name: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      true,
    );
    await renderer.user.idle();
  }
  async function fillConfiguredSearch(value: string) {
    const input = renderer.screen.getByRole("textbox", {
      name: "Search configured destinations",
    });
    assert.equal((await renderer.user.clickTarget(input)).ok, true);
    assert.equal((await renderer.user.fill(value)).ok, true);
    await renderer.user.idle();
  }
  try {
    await clickButton("Refresh configured destinations");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", {
            name: "First destination · account-first / configured-first",
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    await clickButton("Inspect reported identifiers");
    assert.ok(renderer.screen.queryByText("reported-first"));
    await fillConfiguredSearch("account");
    assert.ok(renderer.screen.queryByText("reported-first"));
    const focusWitness = () => {
      const focused = renderer.screen.queryFocused();
      return {
        revision: renderer.accessibility.revision,
        focused: renderer.accessibility.nodes.find((node) => node.id === focused) ?? null,
      };
    };
    const beforePointer = focusWitness();
    const pointer = await renderer.user.clickTarget(
      renderer.screen.getByRole("listitem", {
        name: "Second destination · account-second / configured-second",
      }),
    );
    assert.ok(pointer.ok, describeFocusWitness({ beforePointer, pointer }));
    await renderer.user.idle();
    const afterPointer = focusWitness();
    assert.ok(
      renderer.screen.queryByText(
        "Selected destination: Second destination · account-second / configured-second",
      ),
    );
    assert.equal(renderer.screen.queryByText("reported-first"), null);
    async function focusDestination(name: string) {
      const tabs = [];
      for (let step = 0; step < 20; step++) {
        const row = renderer.screen.getByRole("listitem", { name });
        if (renderer.screen.queryFocused() === row.nodeId) break;
        const tab = await renderer.user.keyboard({ key: "Tab" });
        tabs.push(tab);
        assert.ok(tab.ok, describeFocusWitness({ beforePointer, pointer, afterPointer, tabs }));
      }
      const row = renderer.screen.getByRole("listitem", { name });
      assert.equal(
        renderer.screen.queryFocused(),
        row.nodeId,
        describeFocusWitness({
          beforePointer,
          pointer,
          afterPointer,
          tabs,
          current: focusWitness(),
        }),
      );
      renderer.screen.assertFocus(row.nodeId);
    }
    await focusDestination("Second destination · account-second / configured-second");
    const beforeHome = focusWitness();
    const home = await renderer.user.keyboard({ key: "Home" });
    const homeWitness = describeFocusWitness({
      beforePointer,
      pointer,
      afterPointer,
      beforeHome,
      home,
      afterHome: focusWitness(),
    });
    assert.ok(home.ok, homeWitness);
    assert.equal(home.value.command?.commandId, "selection.first", homeWitness);
    await renderer.user.idle();
    assert.ok(
      renderer.screen.queryByText(
        "Selected destination: First destination · account-first / configured-first",
      ),
      homeWitness,
    );
    await focusDestination("First destination · account-first / configured-first");
    const beforeEnd = focusWitness();
    const last = await renderer.user.keyboard({ key: "End" });
    const endWitness = describeFocusWitness({
      beforePointer,
      pointer,
      afterPointer,
      beforeEnd,
      last,
      afterEnd: focusWitness(),
    });
    assert.ok(last.ok, endWitness);
    assert.equal(last.value.command?.commandId, "selection.last", endWitness);
    await renderer.user.idle();
    assert.ok(
      renderer.screen.queryByText(
        "Selected destination: Second destination · account-second / configured-second",
      ),
    );
    await clickButton("Previous destination");
    assert.ok(
      renderer.screen.queryByText(
        "Selected destination: First destination · account-first / configured-first",
      ),
    );
    await clickButton("Next destination");
    assert.ok(
      renderer.screen.queryByText(
        "Selected destination: Second destination · account-second / configured-second",
      ),
    );
    assert.equal(selections, 0);
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
      "client.profile.open",
      "client.provider.models.list",
    ]);
    await clickButton("Use destination in draft");
    assert.equal(selections, 1);
    assert.equal(browser.canPublishDraft("profile-wide-search"), true);
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
      "client.profile.open",
      "client.provider.models.list",
      "client.profile.authReferences.select",
    ]);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      browser.dispose();
    }
  }
});

void test("configured destinations remain reachable beyond the first visible window", async () => {
  const bindings = Array.from({ length: 6 }, (_, index) => ({
    label: `Account ${index}`,
    credentialReference: `account-${index}`,
    modelReference: `configured-${index}`,
  }));
  for (const route of ["keyboard", "pointer"] as const) {
    const calls: string[] = [];
    const peer = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        assert.equal(request.kind, "request");
        if (request.kind !== "request") throw new Error("expected request");
        calls.push(request.method);
        if (request.method === "client.profile.providerBindings.list")
          return encodeRpcResponse(request.id, { result: { bindings } });
        if (request.method === "client.profile.open")
          return encodeRpcResponse(request.id, {
            result: draftView("profile-window", "configured-0", "account-0"),
          });
        assert.equal(request.method, "client.profile.authReferences.select");
        const target = bindings[5];
        assert.ok(target);
        assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
          profileId: "profile-window",
          credentialReference: target.credentialReference,
          modelReference: target.modelReference,
        });
        return encodeRpcResponse(request.id, {
          result: draftView("profile-window", target.modelReference, target.credentialReference),
        });
      },
      onFrame: () => () => {},
      close: async () => {},
    });
    const browser = createModelBrowser(
      peer,
      () => ({
        profileId: "profile-window",
        sessionId: "session-window",
        generation: 1,
        open: true,
        connected: true,
      }),
      () => {},
      invokerId,
    );
    const renderer = renderView(withOpener(browser.source), {
      viewport: { columns: 100, rows: 36 },
    });
    async function clickButton(name: string) {
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        true,
      );
      await renderer.user.idle();
    }
    async function pressButton(name: string) {
      for (let step = 0; step < 16; step++) {
        const target = renderer.screen.getByRole("button", { name });
        if (renderer.screen.queryFocused() === target.nodeId) break;
        assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      }
      assert.equal(
        renderer.screen.queryFocused(),
        renderer.screen.getByRole("button", { name }).nodeId,
      );
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await renderer.user.idle();
    }
    try {
      if (route === "keyboard") await pressButton("Refresh configured destinations");
      else await clickButton("Refresh configured destinations");
      assert.equal(renderer.screen.queryByText(/Selected destination:/), null);
      assert.deepEqual(calls, ["client.profile.providerBindings.list", "client.profile.open"]);
      assert.equal(
        renderer.screen.queryByRole("listitem", {
          name: "Account 5 · account-5 / configured-5",
        }),
        null,
      );
      if (route === "keyboard") {
        for (let step = 0; step < 5; step++) await pressButton("Next destination");
        assert.ok(
          renderer.screen.queryByText("Selected destination: Account 5 · account-5 / configured-5"),
        );
        await pressButton("Previous destination");
        assert.ok(
          renderer.screen.queryByText("Selected destination: Account 4 · account-4 / configured-4"),
        );
        await pressButton("Next destination");
      } else {
        for (let step = 0; step < 5; step++) await clickButton("Next destination");
        assert.ok(
          renderer.screen.queryByText("Selected destination: Account 5 · account-5 / configured-5"),
        );
        await clickButton("Previous destination");
        assert.ok(
          renderer.screen.queryByText("Selected destination: Account 4 · account-4 / configured-4"),
        );
        await clickButton("Next destination");
        assert.equal(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("listitem", {
                name: "Account 5 · account-5 / configured-5",
              }),
            )
          ).ok,
          true,
        );
      }
      await renderer.user.idle();
      assert.ok(
        renderer.screen.queryByText("Selected destination: Account 5 · account-5 / configured-5"),
      );
      assert.deepEqual(calls, ["client.profile.providerBindings.list", "client.profile.open"]);
      if (route === "keyboard") await pressButton("Use destination in draft");
      else await clickButton("Use destination in draft");
      assert.equal(browser.canPublishDraft("profile-window"), true);
      assert.ok(renderer.screen.queryByText(/Destination in temporary draft/));
      assert.deepEqual(calls, [
        "client.profile.providerBindings.list",
        "client.profile.open",
        "client.profile.authReferences.select",
      ]);
    } finally {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        browser.dispose();
      }
    }
  }
});

void test("configured model preferences keep Close and Stop reachable at 80x24", async () => {
  for (const route of ["pointer", "keyboard"] as const) {
    const binding = {
      label: `${"a".repeat(97)}👩‍💻${"b".repeat(20)}`,
      credentialReference: "account-" + "c".repeat(100),
      modelReference: "model-" + "m".repeat(100),
    };
    const reportedId = `reported-${"r".repeat(115)}-end`;
    let open = true;
    let stops = 0;
    let writes = 0;
    let reads = 0;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hold = false;
    const peer = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        assert.equal(request.kind, "request");
        if (request.kind !== "request") throw new Error("expected request");
        if (request.method === "client.profile.providerBindings.list")
          return encodeRpcResponse(request.id, { result: { bindings: [binding] } });
        if (request.method === "client.profile.open") {
          reads++;
          return encodeRpcResponse(request.id, {
            result: draftView("compact", binding.modelReference, binding.credentialReference),
          });
        }
        if (request.method === "client.provider.models.list") {
          assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
            credentialReference: binding.credentialReference,
            modelReference: binding.modelReference,
          });
          return encodeRpcResponse(request.id, {
            result: {
              credentialReference: binding.credentialReference,
              modelReference: binding.modelReference,
              status: "reported",
              capabilities: "unknown",
              modelIds: [reportedId, "other-id"],
            },
          });
        }
        assert.equal(request.method, "client.profile.authReferences.select");
        assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
          profileId: "compact",
          credentialReference: binding.credentialReference,
          modelReference: binding.modelReference,
        });
        writes++;
        if (hold) await held;
        return encodeRpcResponse(request.id, {
          result: draftView("compact", binding.modelReference, binding.credentialReference),
        });
      },
      onFrame: () => () => {},
      close: async () => {},
    });
    const draftState: ModelDraftState = { unknownDrafts: new Set(), pendingDrafts: new Set() };
    let currentAction = Promise.resolve();
    const browser = createModelBrowser(
      peer,
      () => ({ profileId: "compact", sessionId: "compact", generation: 1, open, connected: true }),
      () => {
        open = false;
      },
      invokerId,
      draftState,
      () =>
        jsx(Stack, {
          direction: "column",
          gap: 0,
          children: [
            jsx(Button, {
              id: "compact-back",
              label: "Back to settings",
              commandId: "test.back",
              style: { layout: { height: { kind: "cells", value: 1 }, padding: 0 } },
            }),
            jsx(Stack, {
              direction: "row",
              gap: 1,
              children: [
                jsx(Button, {
                  id: "compact-stop",
                  label: "Stop current task",
                  commandId: "test.stop",
                  style: {
                    layout: {
                      height: { kind: "cells", value: 1 },
                      padding: 0,
                      width: { kind: "cells", value: 18 },
                    },
                  },
                }),
                jsx(RichText, {
                  columns: Math.max(1, 80 - 19),
                  wrap: true,
                  gap: 0,
                  blocks: [{ kind: "paragraph", text: "Current task active · Stop available" }],
                }),
              ],
            }),
          ],
        }),
    );
    const fallbackActions: Record<string, (context?: UIActionContext) => void | Promise<void>> = {
      "test.stop": () => {
        stops++;
      },
      "test.back": browser.close,
    };
    const { renderer, registry } = renderViewSpied(
      withOpener(browser.source),
      { viewport: { columns: 80, rows: 24 }, actions: fallbackActions },
      (_commandId, handler) => (context) => {
        const result = handler(context);
        currentAction = Promise.resolve(result);
        return result;
      },
    );
    function painted(name: string) {
      const target = renderer.screen.getByRole("button", { name });
      const bounds = target.node?.bounds;
      assert.ok(bounds && bounds.width > 0 && bounds.height > 0, `${name} has no native bounds`);
      assert.ok(bounds.column >= 0 && bounds.row >= 0);
      assert.ok(bounds.column + bounds.width <= 80 && bounds.row + bounds.height <= 24);
      const spans = renderer.frame.spans
        .filter(
          (span) =>
            span.width > 0 &&
            span.row >= bounds.row &&
            span.row < bounds.row + bounds.height &&
            span.startColumn >= bounds.column &&
            span.startColumn + span.width <= bounds.column + bounds.width &&
            span.semanticOwner === String(target.nodeId) &&
            Array.from(
              { length: span.width },
              (_, offset) => renderer.frame.cells[span.row * 80 + span.startColumn + offset],
            ).every((cell) => cell && cell.kind !== "empty" && cell.spanId === span.id),
        )
        .toSorted((left, right) => left.row - right.row || left.startColumn - right.startColumn);
      let text = "";
      let row = -1;
      let column = -1;
      let completeLabel = false;
      for (const span of spans) {
        if (span.row !== row || span.startColumn !== column) text = "";
        text += span.text;
        completeLabel ||= text.includes(name);
        row = span.row;
        column = span.startColumn + span.width;
      }
      assert.ok(completeLabel, `${name} is not painted contiguously by its owner`);
      return target;
    }
    async function activate(name: string) {
      currentAction = Promise.resolve();
      const target = painted(name);
      assert.equal(target.node?.state.disabled, false);
      const commands: Record<string, string> = {
        "Refresh configured destinations": "models.refresh",
        "Next destination": "selection.next",
        "Destination details": "models.details",
        "Next detail page": "models.page",
        "Inspect reported identifiers": "models.inspect",
        Destinations: "models.destinations",
        "Use destination in draft": "models.use",
        "Stop current task": "test.stop",
        Close: "models.close",
        "Read back draft": "models.recover",
        "Back to settings": "test.back",
      };
      const commandTarget = renderer.output.interaction.commandTargets.find(
        (item) =>
          String(item.nodeId) === target.nodeId &&
          baseCommandId(item.semanticCommandId) === commands[name],
      );
      assert.ok(commandTarget, `${name} has no expected command target`);
      if (route === "keyboard") {
        for (let step = 0; step < 20 && renderer.screen.queryFocused() !== target.nodeId; step++)
          assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
        assert.equal(renderer.screen.queryFocused(), target.nodeId);
      }
      const result =
        route === "pointer"
          ? await renderer.user.clickTarget(target)
          : await renderer.user.keyboard({ key: "Enter" });
      assert.ok(result.ok, `${name} activation failed`);
      assert.notEqual(result.value.targetId, null);
      assert.equal(String(result.value.targetId), target.nodeId, `${name} hit another target`);
      assert.equal(result.value.command?.commandId, commandTarget.commandId);
      await currentAction;
      await renderer.user.idle();
    }
    async function readPages(heading?: string) {
      let disclosure = "";
      let sawJoinedEmoji = false;
      for (let iteration = 0; iteration < 20; iteration++) {
        const rows = renderer.screen.captureText().split("\n");
        const start = rows.findIndex((row) => row.includes(heading ?? "Next detail page"));
        const end = rows.findIndex((row) =>
          heading === undefined
            ? row.includes("Model controls (UNVERIFIED-OFFLINE)")
            : /Detail page \d+ of \d+/u.test(row),
        );
        assert.ok(start >= 0 && end > start, "identity page must be physically visible");
        const text = rows
          .slice(start + 1, end)
          .map((row) => row.trim())
          .join("");
        disclosure += text;
        sawJoinedEmoji ||= text.includes("👩‍💻");
        painted("Close");
        painted("Stop current task");
        await activate("Next detail page");
        if (renderer.screen.captureText().includes("Detail page 1 of")) {
          if (heading === undefined)
            assert.ok(sawJoinedEmoji, "a complete joined emoji must be painted on one page");
          return disclosure.replace(/\s/gu, "");
        }
      }
      assert.fail("detail navigation did not return to its first page");
    }
    let mutation: void | Promise<void> = undefined;
    try {
      await activate("Refresh configured destinations");
      const configuredSearch = renderer.screen.getByRole("textbox", {
        name: "Search configured destinations",
      });
      const searchBounds = configuredSearch.node?.bounds;
      assert.ok(searchBounds && searchBounds.width > 0 && searchBounds.height > 0);
      assert.ok(
        searchBounds.column >= 0 &&
          searchBounds.row >= 0 &&
          searchBounds.column + searchBounds.width <= 80 &&
          searchBounds.row + searchBounds.height <= 24,
      );
      const firstDestination = renderer.screen.getByRole("listitem");
      const listBounds = firstDestination.node?.bounds;
      assert.ok(listBounds && listBounds.width > 0 && listBounds.height > 0);
      assert.ok(
        listBounds.column >= 0 &&
          listBounds.row >= 0 &&
          listBounds.column + listBounds.width <= 80 &&
          listBounds.row + listBounds.height <= 24,
      );
      await activate("Next destination");
      painted("Close");
      painted("Stop current task");
      await activate("Destination details");
      painted("Model control defaults");
      assert.match(renderer.screen.captureText(), /Model controls \(UNVERIFIED-OFFLINE\)/u);
      assert.match(renderer.screen.captureText(), /Effort\/thinking controls unavailable/u);
      assert.match(renderer.screen.captureText(), /Subscription usage/u);
      assert.equal(
        await readPages(),
        `Selected destination: ${binding.label} · ${binding.credentialReference} / ${binding.modelReference}`.replace(
          /\s/gu,
          "",
        ),
      );
      painted("Close");
      await activate("Inspect reported identifiers");
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Search reported identifiers" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.fill("reported-")).ok, true);
      await renderer.user.idle();
      assert.equal(await readPages("Reported identifiers (not selectable)"), reportedId);
      assert.equal(renderer.screen.queryByText("other-id"), null);
      await activate("Destinations");
      await activate("Use destination in draft");
      assert.equal(writes, 1, "permitted selection must reach the real peer");
      assert.equal(browser.canPublishDraft("compact"), true);
      const readsBeforePendingWrite = reads;
      hold = true;
      const use = mountedAction(registry, "models.use");
      assert.ok(use);
      mutation = use();
      assert.ok(draftState.pendingDrafts.has("compact"));
      await renderer.user.idle();
      painted("Close");
      await activate("Stop current task");
      assert.equal(stops, 1);
      assert.equal(painted("Use destination in draft").node?.state.disabled, true);
      await dispatchRefused(use, () => [writes, reads]);
      await browser.recoverDraft();
      assert.equal(writes, 2);
      assert.equal(reads, readsBeforePendingWrite, "readback cannot race a pending write");
      await activate("Close");
      assert.equal(open, false);
      release?.();
      await mutation;
      assert.equal(browser.canPublishDraft("compact"), false);
      open = true;
      browser.reopen();
      await renderer.user.idle();
      painted("Close");
      painted("Stop current task");
      await activate("Read back draft");
      assert.equal(reads, readsBeforePendingWrite + 1);
      assert.equal(browser.canPublishDraft("compact"), true);
      await activate("Back to settings");
      assert.equal(open, false);
    } finally {
      release?.();
      await mutation;
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        browser.dispose();
      }
    }
  }
});

void test("configured model preferences bound populated disclosure at 100x24", async () => {
  const binding = {
    label: "L".repeat(100),
    credentialReference: "a".repeat(100),
    modelReference: "m".repeat(100),
  };
  let closed = false;
  let reports = 0;
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected request");
      if (request.method === "client.profile.providerBindings.list")
        return encodeRpcResponse(request.id, { result: { bindings: [binding] } });
      if (request.method === "client.profile.open")
        return encodeRpcResponse(request.id, {
          result: draftView("wide-short", binding.modelReference, binding.credentialReference),
        });
      assert.equal(request.method, "client.provider.models.list");
      assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
        credentialReference: binding.credentialReference,
        modelReference: binding.modelReference,
      });
      reports++;
      return encodeRpcResponse(request.id, {
        result: {
          credentialReference: binding.credentialReference,
          modelReference: binding.modelReference,
          status: "reported",
          capabilities: "unknown",
          modelIds: Array.from({ length: 5 }, (_, index) => `${index}${"r".repeat(127)}`),
        },
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const browser = createModelBrowser(
    peer,
    () => ({
      profileId: "wide-short",
      sessionId: "wide-short",
      generation: 1,
      open: !closed,
      connected: true,
    }),
    () => {
      closed = true;
    },
    invokerId,
  );
  const renderer = renderView(withOpener(browser.source), {
    viewport: { columns: 100, rows: 24 },
  });
  function paintedClose() {
    const close = renderer.screen.getByRole("button", { name: "Close" });
    const bounds = close.node?.bounds;
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    assert.ok(
      bounds.column >= 0 &&
        bounds.row >= 0 &&
        bounds.column + bounds.width <= 100 &&
        bounds.row + bounds.height <= 24,
    );
    const spans = renderer.frame.spans
      .filter(
        (span) =>
          span.width > 0 &&
          span.row >= bounds.row &&
          span.row < bounds.row + bounds.height &&
          span.startColumn >= bounds.column &&
          span.startColumn + span.width <= bounds.column + bounds.width &&
          span.semanticOwner === String(close.nodeId) &&
          Array.from(
            { length: span.width },
            (_, offset) => renderer.frame.cells[span.row * 100 + span.startColumn + offset],
          ).every((cell) => cell && cell.kind !== "empty" && cell.spanId === span.id),
      )
      .toSorted((left, right) => left.row - right.row || left.startColumn - right.startColumn);
    let text = "";
    let row = -1;
    let column = -1;
    let completeLabel = false;
    for (const span of spans) {
      if (span.row !== row || span.startColumn !== column) text = "";
      text += span.text;
      completeLabel ||= text.includes("Close");
      row = span.row;
      column = span.startColumn + span.width;
    }
    assert.ok(completeLabel, "Close is not painted contiguously by its owner");
    return close;
  }
  try {
    await browser.refreshBindings();
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Next destination" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    paintedClose();
    await browser.inspect();
    await renderer.user.idle();
    assert.equal(reports, 1);
    assert.ok(renderer.screen.queryByText(/Detail page 1 of [2-9]\d*/u));
    paintedClose();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Next detail page" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.ok(renderer.screen.queryByText(/Detail page 2 of [2-9]\d*/u));
    assert.equal((await renderer.user.clickTarget(paintedClose())).ok, true);
    await renderer.user.idle();
    assert.equal(closed, true);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      browser.dispose();
    }
  }
});

void test("configured destination search preserves explicit binding identity and stale-action fences", async () => {
  const labelNeedle = "LABEL_SEARCH_127";
  const credentialNeedle = "CREDENTIAL_SEARCH_127";
  const modelNeedle = "MODEL_SEARCH_127";
  const target = {
    label: `Long destination label before ${labelNeedle} after the search token`,
    credentialReference: `viewport-shared-credential-prefix-${"c".repeat(40)}-${credentialNeedle}-${"x".repeat(40)}`,
    modelReference: `model-prefix-${"m".repeat(40)}-${modelNeedle}-${"y".repeat(40)}`,
  };
  const bindings = Array.from({ length: 128 }, (_, index) =>
    index === 127
      ? target
      : {
          label: `Account ${index}`,
          credentialReference:
            index === 4 || index === 64 ? `account-viewport-shared-${index}` : `account-${index}`,
          modelReference: `configured-${index}`,
        },
  );
  const calls: string[] = [];
  let live: ModelBrowserContext = {
    profileId: "profile-search",
    sessionId: "session-search",
    generation: 1,
    open: true,
    connected: true,
  };
  let selections = 0;
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected request");
      calls.push(request.method);
      if (request.method === "client.profile.providerBindings.list")
        return encodeRpcResponse(request.id, { result: { bindings } });
      if (request.method === "client.profile.open")
        return encodeRpcResponse(request.id, {
          result: draftView(live.profileId, "configured-0", "account-0"),
        });
      if (request.method === "client.provider.models.list") {
        assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
          credentialReference: target.credentialReference,
          modelReference: target.modelReference,
        });
        return encodeRpcResponse(request.id, {
          result: {
            credentialReference: target.credentialReference,
            modelReference: target.modelReference,
            status: "reported",
            capabilities: "unknown",
            modelIds: ["reported-only-id"],
          },
        });
      }
      assert.equal(request.method, "client.profile.authReferences.select");
      selections++;
      assert.deepEqual(Object.fromEntries(Object.entries(request.params ?? {})), {
        profileId: "profile-search",
        credentialReference: target.credentialReference,
        modelReference: target.modelReference,
      });
      return encodeRpcResponse(request.id, {
        result: draftView("profile-search", target.modelReference, target.credentialReference),
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const browser = createModelBrowser(
    peer,
    () => live,
    () => {
      live = { ...live, open: false };
    },
    invokerId,
  );
  const { renderer, registry } = renderViewSpied(withOpener(browser.source), {
    viewport: { columns: 80, rows: 24 },
  });
  async function clickButton(name: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      true,
    );
    await renderer.user.idle();
  }
  async function fillSearch(value: string) {
    const input = renderer.screen.getByRole("textbox", {
      name: "Search configured destinations",
    });
    const bounds = input.node?.bounds;
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    assert.ok(bounds.column >= 0 && bounds.row >= 0);
    assert.ok(bounds.column + bounds.width <= 80 && bounds.row + bounds.height <= 24);
    assert.equal((await renderer.user.clickTarget(input)).ok, true);
    assert.equal((await renderer.user.fill(value)).ok, true);
    await renderer.user.idle();
  }
  async function pressButton(name: string) {
    for (let step = 0; step < 20; step++) {
      const targetButton = renderer.screen.getByRole("button", { name });
      if (renderer.screen.queryFocused() === targetButton.nodeId) break;
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    }
    const targetButton = renderer.screen.getByRole("button", { name });
    assert.equal(renderer.screen.queryFocused(), targetButton.nodeId);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
  }
  try {
    await clickButton("Refresh configured destinations");
    assert.deepEqual(calls, ["client.profile.providerBindings.list", "client.profile.open"]);
    for (const needle of [labelNeedle, credentialNeedle, modelNeedle]) {
      await fillSearch(needle.toLocaleLowerCase());
      const row = renderer.screen.getByRole("listitem");
      const bounds = row.node?.bounds;
      assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
      assert.ok(bounds.column >= 0 && bounds.row >= 0);
      assert.ok(bounds.column + bounds.width <= 80 && bounds.row + bounds.height <= 24);
      assert.deepEqual(calls, ["client.profile.providerBindings.list", "client.profile.open"]);
    }
    await fillSearch("reported-only-id");
    assert.equal(renderer.screen.queryByRole("listitem"), null);
    assert.ok(renderer.screen.queryByText(/No matching configured destinations/u));
    assert.deepEqual(calls, ["client.profile.providerBindings.list", "client.profile.open"]);
    await fillSearch("");
    assert.ok(
      renderer.screen.queryByRole("listitem", {
        name: "Account 0 · account-0 / configured-0",
      }),
    );

    await fillSearch(modelNeedle.toLocaleLowerCase());
    const staleRow = mountedAction(registry, "models.binding.127");
    assert.ok(staleRow);
    assert.equal((await renderer.user.clickTarget(renderer.screen.getByRole("listitem"))).ok, true);
    await renderer.user.idle();
    const staleUse = mountedAction(registry, "models.use");
    assert.ok(staleUse);
    assert.equal(selections, 0, "highlighting a filtered row must not publish a selection");
    await clickButton("Inspect reported identifiers");
    assert.ok(renderer.screen.queryByText("reported-only-id"));
    await clickButton("Destinations");
    const callsBeforeHiddenSearch = calls.length;
    await fillSearch("reported-only-id");
    assert.equal(renderer.screen.queryByText("Reported identifiers (not selectable)"), null);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Use destination in draft" }).node?.state
        .disabled,
      true,
    );
    await dispatchRefused(staleRow, () => [selections, calls.length]);
    await dispatchRefused(staleUse, () => [selections, calls.length]);
    assert.equal(selections, 0);
    assert.equal(calls.length, callsBeforeHiddenSearch);

    await fillSearch("");
    assert.ok(
      renderer.screen.queryByRole("listitem", {
        name: "Account 0 · account-0 / configured-0",
      }),
    );
    await fillSearch("viewport-shared");
    const firstMatch = renderer.screen.getByRole("listitem", { name: /^Account 4 ·/u });
    assert.equal((await renderer.user.clickTarget(firstMatch)).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.queryByText("Selected destination: Account 4"));
    assert.equal(selections, 0, "highlighting Account 4 must not publish a selection");
    for (let step = 0; step < 20; step++) {
      const row = renderer.screen.getByRole("listitem", { name: /^Account 4 ·/u });
      if (renderer.screen.queryFocused() === row.nodeId) break;
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    }
    renderer.screen.assertFocus(
      renderer.screen.getByRole("listitem", { name: /^Account 4 ·/u }).nodeId,
    );
    const last = await renderer.user.keyboard({ key: "End" });
    assert.ok(last.ok);
    assert.equal(last.value.command?.commandId, "selection.last");
    await renderer.user.idle();
    assert.ok(renderer.screen.queryByText(/^Selected destination: Long dest/u));
    await clickButton("Previous destination");
    await clickButton("Next destination");
    assert.equal(selections, 0);
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
      "client.profile.open",
      "client.provider.models.list",
    ]);
    await pressButton("Use destination in draft");
    assert.equal(selections, 1);
    assert.equal(browser.canPublishDraft("profile-search"), true);
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
      "client.profile.open",
      "client.provider.models.list",
      "client.profile.authReferences.select",
    ]);

    await fillSearch(labelNeedle.toLocaleLowerCase());
    const staleContextRow = mountedAction(registry, "models.binding.127");
    const staleContextUse = mountedAction(registry, "models.use");
    const beforeContextChange = calls.length;
    live = { ...live, profileId: "profile-replaced", sessionId: "session-replaced", generation: 2 };
    browser.refresh();
    await renderer.user.idle();
    assert.equal(renderer.screen.captureText().includes(labelNeedle.toLocaleLowerCase()), false);
    await dispatchRefused(staleContextRow, () => calls.length);
    await dispatchRefused(staleContextUse, () => calls.length);
    assert.equal(calls.length, beforeContextChange);

    await fillSearch("account-0");
    assert.equal(
      registry.getHandler("models.binding.127"),
      undefined,
      "a row filtered out of the list owns no action",
    );
    const beforeClose = calls.length;
    await clickButton("Close");
    await dispatchRefused(staleContextRow, () => calls.length);
    assert.equal(calls.length, beforeClose);
    live = { ...live, open: true };
    browser.reopen();
    await renderer.user.idle();
    assert.equal(renderer.screen.captureText().includes("account-0"), false);
    assert.equal(calls.length, beforeClose);

    const narrowBrowser = createModelBrowser(
      peer,
      () => live,
      () => {
        live = { ...live, open: false };
      },
      invokerId,
      undefined,
      () =>
        jsx(Button, {
          id: "search-stop",
          label: "Stop current task",
          commandId: "test.stop",
          style: {
            layout: {
              height: { kind: "cells", value: 1 },
              padding: 0,
              width: { kind: "cells", value: 18 },
            },
          },
        }),
    );
    const narrowRenderer = renderView(withOpener(narrowBrowser.source), {
      viewport: { columns: 60, rows: 18 },
      actions: { "test.stop": () => {} },
    });
    try {
      assert.equal(
        (
          await narrowRenderer.user.clickTarget(
            narrowRenderer.screen.getByRole("button", { name: "Refresh configured destinations" }),
          )
        ).ok,
        true,
      );
      await narrowRenderer.user.idle();
      const visibleControls = [
        narrowRenderer.screen.getByRole("button", { name: "Stop current task" }),
        narrowRenderer.screen.getByRole("button", { name: "Close" }),
        narrowRenderer.screen.getByRole("textbox", { name: "Search configured destinations" }),
        narrowRenderer.screen.getByRole("listitem", { name: /^Account 0 ·/u }),
      ];
      for (const control of visibleControls) {
        const bounds = control.node?.bounds;
        assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
        assert.ok(
          bounds.column >= 0 &&
            bounds.row >= 0 &&
            bounds.column + bounds.width <= 60 &&
            bounds.row + bounds.height <= 18,
        );
      }
    } finally {
      try {
        assert.equal(narrowRenderer.dispose().ok, true);
      } finally {
        narrowBrowser.dispose();
      }
    }
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      browser.dispose();
    }
  }
});

for (const presentation of ["Full", "Minimal"] as const) {
  void test(`${presentation} model controls follow supported destination values and retain explicit draft effort`, async () => {
    const live: ModelBrowserContext = {
      profileId: "profile-a",
      sessionId: "session-a",
      generation: 1,
      connected: true,
      open: true,
    };
    const mutations: unknown[] = [];
    const peer = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        assert.equal(request.kind, "request");
        if (request.kind !== "request") throw new Error("expected request");
        if (request.method === "client.profile.providerBindings.list")
          return encodeRpcResponse(request.id, {
            result: {
              bindings: [
                {
                  label: "Reasoning fixture",
                  credentialReference: "account-a",
                  modelReference: "configured-a",
                  family: "responses",
                  model: "gpt-5",
                },
                {
                  label: "Plain fixture",
                  credentialReference: "account-b",
                  modelReference: "configured-b",
                  family: "messages",
                  model: "unknown-model",
                },
              ],
            },
          });
        if (request.method === "client.profile.authReferences.select") {
          mutations.push(JSON.parse(JSON.stringify(request.params)));
          const params = Object.fromEntries(Object.entries(request.params ?? {}));
          const modelReference = params["modelReference"];
          const credentialReference = params["credentialReference"];
          assert.ok(typeof modelReference === "string" && typeof credentialReference === "string");
          return encodeRpcResponse(request.id, {
            result: draftView("profile-a", modelReference, credentialReference),
          });
        }
        assert.equal(request.method, "client.profile.open");
        return encodeRpcResponse(request.id, { result: draftView("profile-a", "configured-a") });
      },
      onFrame: () => () => {},
      close: async () => {},
    });
    const browser = createModelBrowser(
      peer,
      () => live,
      () => {},
      invokerId,
    );
    const renderer = renderView(withOpener(browser.source), {
      viewport: {
        columns: presentation === "Full" ? 110 : 80,
        rows: presentation === "Full" ? 40 : 24,
      },
    });
    async function click(name: string) {
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        true,
      );
      await renderer.user.idle();
    }
    try {
      await browser.refreshBindings();
      await renderer.user.idle();
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", {
              name: "Reasoning fixture · account-a / configured-a",
            }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
      if (presentation === "Minimal") await click("Destination details");
      assert.ok(renderer.screen.getByRole("button", { name: "Effort minimal" }));
      assert.ok(renderer.screen.getByRole("button", { name: "Effort high" }));
      assert.equal(renderer.screen.queryByRole("button", { name: "Effort xhigh" }), null);
      assert.equal(renderer.screen.queryByRole("button", { name: "Thinking on" }), null);
      await click("Effort high");
      await click("Use destination in draft");
      assert.deepEqual(mutations.at(-1), {
        profileId: "profile-a",
        credentialReference: "account-a",
        modelReference: "configured-a",
        controls: { effort: "high" },
      });
      if (presentation === "Minimal") await click("Destinations");
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", {
              name: "Plain fixture · account-b / configured-b",
            }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
      if (presentation === "Minimal") await click("Destination details");
      assert.equal(renderer.screen.queryByRole("button", { name: "Effort high" }), null);
      assert.ok(renderer.screen.queryByText(/Effort\/thinking controls unavailable/));
      assert.ok(renderer.screen.queryByText(/Subscription usage unavailable/));
      await click("Use destination in draft");
      assert.deepEqual(mutations.at(-1), {
        profileId: "profile-a",
        credentialReference: "account-b",
        modelReference: "configured-b",
      });
    } finally {
      assert.equal(renderer.dispose().ok, true);
      browser.dispose();
    }
  });
}

void test(
  "account switch disclosure precedes draft selection and follows confirmed readback",
  { timeout: 32000 },
  async () => {
    let account = "account-a";
    let loseReply = false;
    const selections: string[] = [];
    const currentDraft = () => {
      const profile = draftView("profile-a", "configured", account).profile;
      return {
        ...profile,
        sections: {
          ...profile.sections,
          context: { values: {}, provenance: {} },
          skills: { values: {}, provenance: {} },
        },
      };
    };
    const context: ModelBrowserContext = {
      profileId: "profile-a",
      sessionId: "session-a",
      generation: 1,
      open: true,
      connected: true,
    };
    const browser = createModelBrowser(
      {
        listProviderBindings: async () =>
          ["a", "b"].map((id) => ({
            label: `Account ${id}`,
            credentialReference: `account-${id}`,
            modelReference: "configured",
            family: "responses" as const,
            model: "gpt-5",
          })),
        loadDraft: async () => currentDraft(),
        selectProviderBinding: async (profileId, credentialReference, modelReference) => {
          assert.equal(profileId, "profile-a");
          assert.equal(modelReference, "configured");
          selections.push(credentialReference);
          account = credentialReference;
          if (loseReply) {
            loseReply = false;
            throw new Error("Selection response lost");
          }
          return currentDraft();
        },
      },
      () => context,
      () => {},
      invokerId,
    );
    const renderer = renderView(withOpener(browser.source), {
      viewport: { columns: 110, rows: 40 },
    });
    const choose = async (id: string) => {
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", {
              name: `Account ${id} · account-${id} / configured`,
            }),
          )
        ).ok,
      );
      await renderer.user.idle();
    };
    const hasWarning = () => renderer.screen.captureText().includes("Different account selected");
    try {
      await browser.refreshBindings();
      await renderer.user.idle();
      await choose("a");
      assert.equal(hasWarning(), false);
      await choose("b");
      assert.equal(hasWarning(), true);
      assert.deepEqual(selections, []);
      const use = renderer.screen.getByRole("button", { name: "Use destination in draft" });
      for (let count = 0; count < 20 && renderer.screen.queryFocused() !== use.nodeId; count++)
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
      assert.equal(renderer.screen.queryFocused(), use.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
      await browser.source.whenIdle();
      await renderer.user.idle();
      assert.deepEqual(selections, ["account-b"]);
      assert.equal(hasWarning(), false);
      await choose("a");
      assert.equal(hasWarning(), true);
      assert.deepEqual(selections, ["account-b"]);
      loseReply = true;
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Use destination in draft" }),
          )
        ).ok,
      );
      await browser.source.whenIdle();
      await renderer.user.idle();
      assert.deepEqual(selections, ["account-b", "account-a"]);
      assert.ok(
        renderer.screen.getByRole("button", { name: "Use destination in draft" }).node?.state
          .disabled,
      );
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Read back draft" }),
          )
        ).ok,
      );
      await browser.source.whenIdle();
      await renderer.user.idle();
      await choose("b");
      assert.equal(
        hasWarning(),
        true,
        "Recovered account A must warn before choosing B without Refresh",
      );
      assert.deepEqual(selections, ["account-b", "account-a"]);
    } finally {
      assert.ok(renderer.dispose().ok);
      browser.dispose();
    }
  },
);
