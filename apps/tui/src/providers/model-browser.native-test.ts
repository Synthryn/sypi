import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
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
      "model-invoker",
      draftState,
    );
  }
  let browser = makeBrowser();
  function makeRenderer() {
    return testRender(browser.source, {
      viewport: { columns: 100, rows: 36 },
      actions: browser.actions,
    });
  }
  let renderer = makeRenderer();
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
    renderer = makeRenderer();
  }
  function getAction(name: string) {
    const action = browser.actions[name];
    assert.ok(action);
    return action;
  }
  async function invokeAction(name: string) {
    await getAction(name)();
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
        (item) => item.semanticCommandId === commandId,
      );
      assert.ok(target);
      return { commandId, nodeId: String(target.nodeId) };
    });
    // Context changes before dispatch must not send the previously highlighted account.
    const beforeSwitch = calls.length;
    live = { ...live, profileId: "profile-before-dispatch", generation: 2 };
    assert.deepEqual(
      browser.getActionOrigins(),
      [],
      "context changes expire exposed origins before the next render",
    );
    await browser.inspect();
    assert.equal(calls.length, beforeSwitch);
    await browser.refreshBindings();
    await renderer.user.idle();
    await invokeAction("models.binding.0");
    await renderer.user.idle();
    for (const retained of retainedOrigins) {
      assert.equal(
        browser
          .getActionOrigins()
          .some(
            (origin) =>
              origin.commandId === retained.commandId && origin.nodeId === retained.nodeId,
          ),
        false,
        "a replacement context must not register the previous context's controls",
      );
    }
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
    await oldBindingAction();
    assert.equal(calls.length, reopeningCalls);
    live = { ...live, open: true };
    recreate();
    assert.equal(browser.canPublishDraft(live.profileId), false);
    for (let iteration = 0; iteration < 2; iteration++) {
      browser.close();
      live = { ...live, open: true };
      browser.reopen();
      await renderer.user.idle();
      await oldBindingAction();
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
    const mutating = getAction("models.use")();
    assert.ok(pending);
    const pendingCalls = calls.length;
    const disposedUse = getAction("models.use");
    recreate();
    assert.equal(browser.canPublishDraft(live.profileId), false);
    assert.equal(draftState.unknownDrafts.has(live.profileId), true);
    assert.equal(draftState.pendingDrafts.has(live.profileId), true);
    await disposedUse();
    hold = false;
    await browser.refreshBindings();
    await renderer.user.idle();
    await invokeAction("models.binding.0");
    await renderer.user.idle();
    const pendingSelectionCalls = calls.length;
    await invokeAction("models.use");
    await browser.recoverDraft();
    assert.equal(calls.length, pendingSelectionCalls);
    assert.equal(pendingSelectionCalls, pendingCalls + 1);
    releasePending();
    await mutating;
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
    "model-invoker",
  );
  const unsupportedRenderer = testRender(unsupported.source, {
    viewport: { columns: 100, rows: 36 },
    actions: unsupported.actions,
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
    "model-invoker",
  );
  const renderer = testRender(browser.source, {
    viewport: { columns: 100, rows: 36 },
    actions: browser.actions,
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
            name: `${"L".repeat(15)}…${"L".repeat(15)} · ${"a".repeat(15)}…${"a".repeat(15)} / ${"m".repeat(15)}…${"m".repeat(15)}`,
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
      (row, index) => index > reportedStart && row.includes("Reasoning, pricing, quota"),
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
      "client.provider.models.list",
    ]);
    await clickButton("Use destination in draft");
    assert.equal(browser.canPublishDraft("profile-long"), true);
    assert.ok(renderer.screen.queryByText(/Destination in temporary draft/));
    assert.deepEqual(calls, [
      "client.profile.providerBindings.list",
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
      "model-invoker",
    );
    const renderer = testRender(browser.source, {
      viewport: { columns: 100, rows: 36 },
      actions: browser.actions,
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
      assert.deepEqual(calls, ["client.profile.providerBindings.list"]);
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
      assert.deepEqual(calls, ["client.profile.providerBindings.list"]);
      if (route === "keyboard") await pressButton("Use destination in draft");
      else await clickButton("Use destination in draft");
      assert.equal(browser.canPublishDraft("profile-window"), true);
      assert.ok(renderer.screen.queryByText(/Destination in temporary draft/));
      assert.deepEqual(calls, [
        "client.profile.providerBindings.list",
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
