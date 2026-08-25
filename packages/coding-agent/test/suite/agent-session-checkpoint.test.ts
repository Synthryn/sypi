import type { AgentTool } from "@synthryn/sypi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionFactory } from "../../src/index.ts";
import type {
  CheckpointSnapshotFailureDiagnostic,
  CheckpointStorePort,
} from "../../src/core/checkpoint-lifecycle.ts";
import { isCheckpointSessionEntry } from "../../src/core/checkpoint-session.ts";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

const rewindExtension: ExtensionFactory = (api) => {
  api.registerTool({
    name: "rewind",
    label: "Rewind",
    description: "rewind to the saved conversation point",
    parameters: Type.Object({}),
    execute: async (_toolCallId, _params, _signal, _onUpdate, ctx) => {
      const target = ctx.sessionManager
        .getEntries()
        .find(
          (entry) =>
            entry.type === "message" &&
            entry.message.role === "assistant" &&
            entry.message.content.some(
              (part) => part.type === "text" && part.text === "checkpoint context",
            ),
        );
      if (target === undefined) throw new Error("checkpoint entry missing");
      if (ctx.rewindConversation === undefined) throw new Error("checkpoint rewind unavailable");
      await ctx.rewindConversation(target.id);
      return { content: [{ type: "text", text: "rewinding" }], details: {} };
    },
  });
};

function checkpointStore(triggers: string[]): CheckpointStorePort {
  let next = 0;
  return {
    snapshot: async (trigger) => {
      triggers.push(trigger);
      next += 1;
      return { kind: "committed", commit: `commit-${next}`, files: 1 };
    },
    head: async () => undefined,
    label: async () => undefined,
    list: async () => [],
    resolveRef: async () => undefined,
    restoreFiles: async () => 0,
    restoreFile: async () => ({ kind: "missing" }),
  };
}

function checkpointHost(triggers: string[]) {
  return {
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    config: () => ({ listLimit: 20, execOutputClamp: 500 }),
    createStore: () => checkpointStore(triggers),
  };
}

function failingCheckpointHost(diagnostics: CheckpointSnapshotFailureDiagnostic[]) {
  return {
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    config: () => ({ listLimit: 20, execOutputClamp: 500 }),
    onSnapshotFailure: (diagnostic: CheckpointSnapshotFailureDiagnostic) =>
      diagnostics.push(diagnostic),
    createStore: (): CheckpointStorePort => ({
      snapshot: async () => {
        throw new Error("checkpoint storage unavailable");
      },
      head: async () => undefined,
      label: async () => undefined,
      list: async () => [],
      resolveRef: async () => undefined,
      restoreFiles: async () => 0,
      restoreFile: async () => ({ kind: "missing" }),
    }),
  };
}

describe("AgentSession checkpoint lifecycle", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.cleanup();
  });

  it("continues after a tool-requested rewind from the restored branch", async () => {
    const harness = await createHarness({ extensionFactories: [rewindExtension] });
    harnesses.push(harness);
    harness.session.setActiveToolsByName(["rewind"]);
    harness.setResponses([
      fauxAssistantMessage("checkpoint context"),
      fauxAssistantMessage(fauxToolCall("rewind", {}), { stopReason: "toolUse" }),
      (context) => {
        const texts = context.messages
          .filter((message) => message.role === "user")
          .map((message) => getMessageText(message));
        expect(texts).not.toContain("discard this turn");
        return fauxAssistantMessage("restored continuation");
      },
    ]);

    await harness.session.prompt("checkpoint me");
    await harness.session.prompt("discard this turn");
    await harness.session.prompt("continue from checkpoint");

    expect(harness.getPendingResponseCount()).toBe(0);
    expect(
      harness.session.messages.some((message) => getMessageText(message) === "discard this turn"),
    ).toBe(false);
    expect(harness.session.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "restored continuation" }],
    });
  });

  it("records core turn and successful final tool snapshots without extensions", async () => {
    const triggers: string[] = [];
    const write: AgentTool = {
      name: "write",
      label: "Write",
      description: "writes for checkpoint coverage",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "written" }], details: undefined }),
    };
    const harness = await createHarness({
      tools: [write],
      checkpointHost: {
        ...checkpointHost(triggers),
      },
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("write", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("write");

    expect(triggers).toEqual(["turn start", "write", "turn start"]);
    expect(
      harness.sessionManager
        .getEntries()
        .flatMap((entry) => (isCheckpointSessionEntry(entry) ? [entry.data] : [])),
    ).toEqual([
      { commit: "commit-1", trigger: "turn start" },
      { commit: "commit-2", trigger: "write", entryId: expect.any(String) },
      { commit: "commit-3", trigger: "turn start", entryId: expect.any(String) },
    ]);
  });

  it("keeps one lifecycle across reload without extension handlers", async () => {
    const triggers: string[] = [];
    const harness = await createHarness({ checkpointHost: checkpointHost(triggers) });
    harnesses.push(harness);
    harness.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);

    await harness.session.prompt("first");
    await harness.session.reload();
    await harness.session.prompt("second");

    expect(triggers).toEqual(["turn start", "turn start"]);
  });

  it("reports automatic snapshot failures while the extension-free loop completes", async () => {
    const diagnostics: CheckpointSnapshotFailureDiagnostic[] = [];
    const write: AgentTool = {
      name: "write",
      label: "Write",
      description: "writes for checkpoint failure coverage",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "written" }], details: undefined }),
    };
    const harness = await createHarness({
      tools: [write],
      checkpointHost: failingCheckpointHost(diagnostics),
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("write", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await expect(harness.session.prompt("write")).resolves.toBeUndefined();

    expect(
      harness.eventsOfType("checkpoint_snapshot_failed").map((event) => ({
        trigger: event.diagnostic.trigger,
        message: event.diagnostic.error.message,
      })),
    ).toEqual([
      { trigger: "turn start", message: "checkpoint storage unavailable" },
      { trigger: "write", message: "checkpoint storage unavailable" },
      { trigger: "turn start", message: "checkpoint storage unavailable" },
    ]);
    expect(diagnostics).toHaveLength(3);
  });
});
