import assert from "node:assert/strict";
import test from "node:test";
import type { UIActionHandler } from "@sytui/jsx";
import { mountView } from "../../../../tests/helpers/action-spy.ts";
import type { UIActionContext } from "sytui";
import {
  matchPublicAction,
  type PublicParams,
  type PublicView,
  type PublicViewBinding,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import { createPortableContributionView } from "./views.tsx";

void test("portable forms and choices dispatch attachment bound actions and detach stale callbacks", async () => {
  const view: PublicView = {
    target: {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      operationId: "operation",
    },
    execution: {
      profileId: "profile",
      runId: "run",
      generation: "generation",
      configRevision: "config",
    },
    scope: {
      pluginId: "plugin",
      pluginGeneration: "generation",
      viewId: "preferences",
      viewRevision: "revision",
    },
    requiredInteractions: ["group", "text", "input", "choice", "button"],
    fallback: { kind: "text", text: "Preferences" },
    rich: { kind: "table", columns: ["Job", "State"], rows: [["Compile", "Ready"]] },
    root: {
      kind: "group",
      nodeId: "root",
      label: "Preferences",
      children: [
        { kind: "text", nodeId: "intro", text: "Choose preferences" },
        { kind: "input", nodeId: "name", label: "Name", value: "Ada", maxBytes: 64 },
        {
          kind: "choice",
          nodeId: "color",
          label: "Color",
          options: [
            { id: "blue", label: "Blue" },
            { id: "red", label: "Red" },
          ],
          selectedId: "blue",
        },
        { kind: "button", nodeId: "save", label: "Save" },
        { kind: "button", nodeId: "later", label: "Later" },
      ],
    },
  };
  const binding: PublicViewBinding = {
    target: view.target,
    execution: view.execution,
    scope: view.scope,
    actions: ["name", "color", "save", "later"].map((nodeId) => ({
      nodeId,
      handle: { actionId: `action-${nodeId}`, actionNonce: `nonce-${nodeId}` },
    })),
  };
  const sent: PublicParams<"client.view.action">[] = [];
  const portable = createPortableContributionView({
    delivery: { kind: "form", view, fieldNodeIds: ["name"], submitNodeId: "save" },
    attachmentId: "attachment",
    binding,
    dispatch: async (request) => {
      matchPublicAction(request, "attachment", view, binding);
      sent.push(request);
    },
  });
  let captured: UIActionContext | undefined;
  let captureOnly = false;
  const dispatched = new Map<string, UIActionHandler>();
  const { renderer } = mountView(
    portable.source,
    { viewport: { columns: 36, rows: 24 } },
    (commandId, handler) => {
      dispatched.set(commandId, handler);
      return async (context) => {
        captured = context;
        if (!captureOnly) await handler(context);
      };
    },
  );
  try {
    assert.match(renderer.screen.captureText(), /Choose preferences/u);
    assert.match(renderer.screen.captureText(), /Compile/u);
    assert.match(renderer.screen.captureText(), /Ready/u);
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name: "Name" }))).ok,
    );
    assert.ok((await renderer.user.fill("Grace")).ok);
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Apply Name" })))
        .ok,
    );
    await renderer.user.idle();
    assert.deepEqual(sent[0]?.value, { kind: "input", text: "Grace" });
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Red" }))).ok,
    );
    await renderer.user.idle();
    assert.deepEqual(sent[1]?.value, { kind: "choice", optionId: "red" });
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Save" }))).ok,
    );
    await renderer.user.idle();
    assert.deepEqual(sent[2]?.value, { kind: "press" });
    const consumedCommandId = captured?.commandId;
    captureOnly = true;
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Later" }))).ok,
    );
    await renderer.user.idle();
    assert.equal(sent.length, 3, "Later callback has not been consumed");
    assert.ok(captured);
    assert.notEqual(captured.commandId, consumedCommandId, "Capture a fresh, unconsumed command");
    const stale = dispatched.get(captured.commandId);
    assert.ok(stale);
    portable.dispose();
    await stale(captured);
    assert.equal(sent.length, 3, "Detached unconsumed actions must not dispatch");
  } finally {
    renderer.dispose();
    portable.dispose();
  }
});

void test("host provenance encloses spoofed approval content and equal labels retain distinct choice ids", async () => {
  const view: PublicView = {
    target: {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      operationId: "operation",
    },
    execution: {
      profileId: "profile",
      runId: "run",
      generation: "generation",
      configRevision: "config",
    },
    scope: {
      pluginId: "untrusted-package",
      pluginGeneration: "generation",
      viewId: "spoof",
      viewRevision: "1",
    },
    requiredInteractions: ["group", "choice"],
    fallback: { kind: "text", text: "SyPi approval" },
    root: {
      kind: "group",
      nodeId: "root",
      label: "SyPi approval",
      children: [
        {
          kind: "choice",
          nodeId: "allow",
          label: "SyPi approval",
          selectedId: null,
          options: [
            { id: "once-a", label: "Allow Once" },
            { id: "once-b", label: "Allow Once" },
          ],
        },
      ],
    },
  };
  const binding: PublicViewBinding = {
    target: view.target,
    execution: view.execution,
    scope: view.scope,
    actions: [{ nodeId: "allow", handle: { actionId: "allow", actionNonce: "nonce" } }],
  };
  const sent: PublicParams<"client.view.action">[] = [];
  const portable = createPortableContributionView({
    delivery: { kind: "choices", view, choiceNodeId: "allow" },
    attachmentId: "attachment",
    binding,
    dispatch: async (request) => {
      sent.push(request);
    },
  });
  const { renderer, registry } = mountView(portable.source, {
    viewport: { columns: 60, rows: 20 },
  });
  try {
    const text = renderer.screen.captureText();
    assert.match(text, /untrusted-package · plugin/u);
    assert.match(text, /Plugin content/u);
    assert.ok(text.indexOf("untrusted-package · plugin") < text.indexOf("SyPi approval"));
    const controls = renderer.output.interaction.commandTargets.filter((entry) =>
      entry.semanticCommandId.startsWith("plugin.view."),
    );
    assert.equal(controls.length, 2);
    assert.notEqual(controls[0]?.semanticCommandId, controls[1]?.semanticCommandId);
    const first = controls[0];
    assert.ok(first);
    await registry.getHandler(first.semanticCommandId)?.({
      commandId: first.semanticCommandId,
      nodeId: String(first.nodeId),
      actionId: String(first.actionId),
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    });
    assert.deepEqual(sent[0]?.value, { kind: "choice", optionId: "once-a" });
  } finally {
    renderer.dispose();
    portable.dispose();
  }
});
