import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import { withInvoker } from "../../../../tests/helpers/react-view.ts";
import {
  dispatchRefused,
  mountedAction,
  mountView,
  type MountedNode,
} from "../../../../tests/helpers/action-spy.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { httpRevisionFixture } from "../../../../tests/fixtures/mcp-revisions.mjs";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  createMcpSettingsEditor,
  type McpEditorIdentity,
  type McpSettingsEditor,
} from "./settings-editor.tsx";
import type { McpContextHistory } from "./context-view.tsx";

function mountEditor(editor: McpSettingsEditor, invokerId: string): MountedNode {
  return mountView(
    withInvoker(editor.source, {
      id: invokerId,
      label: "Open MCP settings",
      commandId: "fixture.open",
    }),
    { viewport: { columns: 80, rows: 24 } },
  );
}

function metadata(message: ControlObject): ControlObject | undefined {
  if (message["method"] === "resources/list")
    return { resources: [{ uri: "file:///workspace/note.txt", name: "Retained note" }] };
  if (message["method"] === "prompts/list")
    return { prompts: [{ name: "review", arguments: [{ name: "code", required: true }] }] };
  return undefined;
}

void test(
  "native MCP context selection uses distinct human consent and stored output without model submission",
  { timeout: 120_000 },
  async () => {
    let reads = 0;
    let gets = 0;
    const wire = await httpRevisionFixture("2026-07-28", {
      capabilities: { resources: {}, prompts: {} },
      requireClientInfo: true,
      contextReply: (message) => {
        const listed = metadata(message);
        if (listed) return listed;
        if (message["method"] === "resources/read") {
          reads++;
          return {
            contents: [
              {
                uri: "file:///workspace/note.txt",
                text: "Native retained context, not user authority",
              },
            ],
          };
        }
        if (message["method"] === "prompts/get") {
          gets++;
          return {
            messages: [
              { role: "user", content: { type: "text", text: "Native untrusted prompt context" } },
            ],
          };
        }
        return undefined;
      },
    });
    const f = await recordedServiceFixture("native-context", "client.mcp.context.invoke");
    let editor: McpSettingsEditor | undefined;
    let renderer: ComponentTestRenderer<null> | undefined;
    try {
      const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
      const settings = await f.peer.getMcpSettings(profileId);
      await f.peer.setMcpSettings(profileId, "profile", settings.revision, {
        id: "context-peer",
        name: "Native context fixture",
        enabled: true,
        transport: { kind: "remote", url: wire.endpoint, protocolVersion: "2026-07-28" },
      });
      await f.peer.connectMcpServer(profileId, "context-peer");
      const identity: McpEditorIdentity = {
        profileId,
        sessionId: f.identity.sessionId,
        generation: 1,
        open: true,
        connected: true,
      };
      const history: McpContextHistory = new Map();
      const invokerId = allocateNodeId();
      editor = createMcpSettingsEditor({
        peer: f.peer,
        connections: f.peer,
        contexts: f.peer,
        getContextHistory: () => history,
        getIdentity: () => identity,
        onClose() {},
        invokerId,
      });
      const active = editor;
      const mounted = mountEditor(active, invokerId);
      renderer = mounted.renderer;
      const registry = mounted.registry;
      const surface = renderer;
      async function idle() {
        await active.source.whenIdle();
        assert.ok((await surface.user.idle()).ok);
      }
      async function click(role: "button" | "listitem" | "textbox", name: string) {
        assert.ok(
          (await surface.user.clickTarget(surface.screen.getByRole(role, { name }))).ok,
          name,
        );
        await idle();
      }
      async function ready(text: string) {
        await waitForNativeWorkspace(
          active.source,
          surface,
          () => surface.screen.captureText().includes(text),
          text,
        );
      }
      async function findDetails(text: string) {
        for (let page = 0; page < 24; page++) {
          const visible = surface.screen.captureText();
          if (visible.replace(/\s/gu, "").includes(text.replace(/\s/gu, ""))) return;
          assert.equal(
            surface.screen.getByRole("button", { name: "Next details" }).node?.state.disabled,
            false,
            `missing readable context ${text}\n${visible}`,
          );
          await click("button", "Next details");
        }
        assert.fail(`context details were not reachable: ${text}`);
      }
      await click("button", "Refresh");
      await ready("context-peer: enabled");
      await click("listitem", "context-peer: enabled · profile · connected");
      await click("button", "Browse contexts");
      assert.equal(
        wire.messages.length,
        1,
        "opening context UI must not fetch capability metadata/content",
      );
      await click("button", "Load contexts");
      await ready("Resource: Retained note");
      await click("listitem", "Resource: Retained note");
      const oldRead = surface.screen.getByRole("button", { name: "Read selected resource" }).nodeId;
      assert.ok(oldRead);
      const oldRetrieve = mountedAction(registry, "mcpContext.retrieve");
      assert.equal(reads, 0);
      assert.equal(gets, 0);
      await click("button", "Read selected resource");
      await ready("Allow Once");
      await findDetails("file:///workspace/note.txt");
      assert.ok(surface.screen.captureText().includes("Workspace"));
      assert.ok(surface.screen.captureText().includes("Always"));
      await click("button", "Deny");
      await waitForNativeWorkspace(
        active.source,
        surface,
        () =>
          surface.screen.captureText().includes("Read selected resource") &&
          surface.screen.getByRole("button", { name: "Read selected resource" }).node?.state
            .disabled === false,
        "denied context settled",
      );
      assert.equal(reads, 0);
      const stale: UIActionContext = {
        commandId: "mcpContext.retrieve",
        actionId: "old-resource-target",
        nodeId: oldRead,
        inputRoute: "pointer",
      };
      await dispatchRefused(
        () => oldRetrieve(stale),
        () => reads,
      );
      await idle();
      assert.equal(
        surface.screen.getByRole("button", { name: "Read selected resource" }).node?.state.disabled,
        false,
      );
      assert.equal(reads, 0);
      await click("button", "Read selected resource");
      await ready("Allow Once");
      await click("button", "Allow Once — this operation only");
      await waitForNativeWorkspace(
        active.source,
        surface,
        () => reads === 1 && surface.screen.captureText().includes("Untrusted stored output"),
        "actual allowed resource original",
      );
      await findDetails("Native retained context");
      await click("button", "Back to MCP preferences");
      await click("button", "Browse contexts");
      await click("button", "Read stored context output");
      await ready("Untrusted stored output");
      await findDetails("Native retained context");
      assert.equal(reads, 1);
      await click("button", "Load contexts");
      await ready("Prompt: review");
      await click("listitem", "Prompt: review");
      await click("textbox", "Prompt arguments (JSON)");
      assert.ok((await surface.user.fill('{"code":"review me"}')).ok);
      await idle();
      await click("button", "Get selected prompt");
      await ready("Allow Once");
      await findDetails("review me");
      await click("button", "Allow Once — this operation only");
      await waitForNativeWorkspace(
        active.source,
        surface,
        () => gets === 1 && surface.screen.captureText().includes("Untrusted stored output"),
        "actual allowed prompt original",
      );
      await findDetails("Native untrusted prompt context");
      assert.equal(reads, 1);
      assert.equal(gets, 1);
    } finally {
      if (renderer) assert.ok(renderer.dispose().ok);
      editor?.dispose();
      await f.close();
      await wire.close();
    }
  },
);

void test(
  "native MCP context owners cancel pending consent and reject stale profile origins",
  { timeout: 120_000 },
  async () => {
    let reads = 0;
    const wire = await httpRevisionFixture("2026-07-28", {
      capabilities: { resources: {}, prompts: {} },
      contextReply: (message) => {
        const listed = metadata(message);
        if (listed) return listed;
        if (message["method"] === "resources/read") {
          reads++;
          return { contents: [{ uri: "file:///workspace/note.txt", text: "must not be read" }] };
        }
        return undefined;
      },
    });
    const f = await recordedServiceFixture("native-context-owner", "client.mcp.context.invoke");
    let editor: McpSettingsEditor | undefined;
    let renderer: ComponentTestRenderer<null> | undefined;
    try {
      const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
      const settings = await f.peer.getMcpSettings(profileId);
      await f.peer.setMcpSettings(profileId, "profile", settings.revision, {
        id: "context-peer",
        name: "Owner context fixture",
        enabled: true,
        transport: { kind: "remote", url: wire.endpoint, protocolVersion: "2026-07-28" },
      });
      await f.peer.connectMcpServer(profileId, "context-peer");
      let identity: McpEditorIdentity = {
        profileId,
        sessionId: f.identity.sessionId,
        generation: 1,
        open: true,
        connected: true,
      };
      const history: McpContextHistory = new Map();
      const invokerId = allocateNodeId();
      editor = createMcpSettingsEditor({
        peer: f.peer,
        connections: f.peer,
        contexts: f.peer,
        getContextHistory: () => history,
        getIdentity: () => identity,
        onClose() {},
        invokerId,
      });
      const active = editor;
      const mounted = mountEditor(active, invokerId);
      renderer = mounted.renderer;
      const registry = mounted.registry;
      const surface = renderer;
      async function idle() {
        await active.source.whenIdle();
        assert.ok((await surface.user.idle()).ok);
      }
      async function click(role: "button" | "listitem", name: string) {
        assert.ok(
          (await surface.user.clickTarget(surface.screen.getByRole(role, { name }))).ok,
          name,
        );
        await idle();
      }
      async function ready(text: string) {
        await waitForNativeWorkspace(
          active.source,
          surface,
          () => surface.screen.captureText().includes(text),
          text,
        );
      }
      await click("button", "Refresh");
      await ready("context-peer: enabled");
      await click("listitem", "context-peer: enabled · profile · connected");
      await click("button", "Browse contexts");
      await click("button", "Load contexts");
      await ready("Resource: Retained note");
      await click("listitem", "Resource: Retained note");
      await click("button", "Read selected resource");
      await ready("Allow Once");
      const allow = surface.screen.getByRole("button", {
        name: "Allow Once — this operation only",
      }).nodeId;
      assert.ok(allow);
      const allowCommand = surface.output.interaction.commandTargets.find(
        (target) => String(target.nodeId) === allow,
      )?.semanticCommandId;
      assert.ok(allowCommand);
      const oldConsent = mountedAction(registry, allowCommand);
      identity = { ...identity, profileId: "replacement-profile", generation: 2 };
      active.invalidate();
      await idle();
      await dispatchRefused(
        () =>
          oldConsent({
            commandId: allowCommand,
            actionId: "old-consent",
            nodeId: allow,
            inputRoute: "pointer",
          }),
        () => reads,
      );
      await idle();
      assert.equal(reads, 0);
      identity = { ...identity, profileId, generation: 3 };
      active.invalidate();
      await idle();
      await click("button", "Refresh");
      await ready("context-peer: enabled");
      await click("listitem", "context-peer: enabled · profile · connected");
      await click("button", "Browse contexts");
      await click("button", "Read stored context output");
      await ready("Stored output unavailable");
      assert.equal(reads, 0);
    } finally {
      if (renderer) assert.ok(renderer.dispose().ok);
      editor?.dispose();
      await f.close();
      await wire.close();
    }
  },
);
