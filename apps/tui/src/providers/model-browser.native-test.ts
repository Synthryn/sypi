import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { jsx } from "sytui/jsx-runtime";
import { Button, RichText, Stack } from "sytui/ui";
import type { UIActionContext } from "sytui";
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
      "model-invoker",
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
    const renderer = testRender(browser.source, {
      viewport: { columns: 80, rows: 24 },
      actions: Object.fromEntries(
        Object.entries({
          ...browser.actions,
          "test.stop": () => {
            stops++;
          },
          "test.back": browser.close,
        }).map(([name, action]) => [
          name,
          (context?: UIActionContext) => {
            const invoke: (context?: UIActionContext) => void | Promise<void> = action;
            const result = invoke(context);
            currentAction = Promise.resolve(result);
            return result;
          },
        ]),
      ),
    });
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
          String(item.nodeId) === target.nodeId && item.semanticCommandId === commands[name],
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
      assert.equal(String(result.value.targetId), target.nodeId);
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
        const end = rows.findIndex((row) => /Detail page \d+ of \d+/u.test(row));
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
      await activate("Next destination");
      painted("Close");
      painted("Stop current task");
      await activate("Destination details");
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
      hold = true;
      const use = browser.actions["models.use"];
      assert.ok(use);
      mutation = use();
      assert.ok(draftState.pendingDrafts.has("compact"));
      await renderer.user.idle();
      painted("Close");
      await activate("Stop current task");
      assert.equal(stops, 1);
      assert.equal(painted("Use destination in draft").node?.state.disabled, true);
      await use();
      await browser.recoverDraft();
      assert.equal(writes, 2);
      assert.equal(reads, 0, "readback cannot race a pending write");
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
      assert.equal(reads, 1);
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
    "model-invoker",
  );
  const renderer = testRender(browser.source, {
    viewport: { columns: 100, rows: 24 },
    actions: browser.actions,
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
