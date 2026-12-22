import { expect, it } from "vitest";
import type {
  LoopInput,
  ToolOffer,
} from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";
import { PluginTurnBackend } from "../../../../packages/runtime/src/plugins/turn-service.ts";

it.each(["all", "pinned", "on-demand"] as const)(
  "a withdrawn tool still dispatches only when the turn retains it (%s tools)",
  async (strategy) => {
    const offer: ToolOffer = {
      target: { kind: "mcp", selectionId: "lookup", toolId: "lookup" },
      alias: "lookup",
      description: "Lookup",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      schemaRevision: "1",
    };
    let snapshot: LoopInput = {
      turnId: "turn",
      contextRevision: "1",
      conversation: [],
      tools: [offer],
      model: {
        modelId: "model",
        capabilities: ["tool-calls"],
        options: { effort: [], maxOutputTokens: 32 },
      },
      limits: { modelCalls: 2, toolCalls: 2 },
    };
    const backend = new PluginTurnBackend();
    backend.bind("operation", {
      get snapshot() {
        return snapshot;
      },
      retainedTools: strategy === "all" ? [offer] : [],
      model: async () => {
        throw new Error("withdrawn tools must not reach model publication");
      },
      tool: async (effect) => ({
        callId: effect.callId,
        contextRevision: "1",
        result: { status: "refused", text: "denied", artifacts: [] },
      }),
    });
    const context: EffectBackendContext = {
      occurrence: {
        instance: {
          runtimeId: "runtime",
          instanceId: "instance",
          profileId: "profile",
          generation: "1",
          configRevision: "1",
          stateNamespace: "private",
          package: {
            origin: "local",
            id: "example",
            digest: "sha256-reviewed",
            version: { major: 1, minor: 0, patch: 0 },
          },
        },
        operationId: "operation",
        runId: "turn",
        permissionMode: "declared",
        requestedCapabilities: ["model.request", "tool.call"],
        permissionCeiling: ["model.request", "tool.call"],
        deadline: 10000,
        purpose: "invocation",
        admittedConfig: {},
        registryLease: "lease",
      },
      occurrenceId: "occurrence",
      actionId: "action",
      actionRevision: "1",
      signal: new AbortController().signal,
      deadline: 10000,
      assertCurrent() {},
    };
    const call = {
      kind: "tool.call",
      turnId: "turn",
      callId: "permitted",
      tool: offer.target,
      arguments: {},
    } as const;
    expect(await (await backend.prepare(call, context)).dispatch()).toMatchObject({
      callId: "permitted",
    });
    snapshot = { ...snapshot, tools: [] };
    await expect(
      backend.prepare(
        {
          kind: "model.request",
          turnId: "turn",
          contextRevision: "1",
          messages: [],
          tools: [offer.target],
          options: { effort: null, maxOutputTokens: 32 },
        },
        context,
      ),
    ).rejects.toThrow("revision-conflict");
    const stale = await backend
      .prepare({ ...call, callId: "stale" }, context)
      .then((slot) => slot.dispatch())
      .catch((error: unknown) => {
        if (!(error instanceof Error)) throw error;
        return error.message;
      });
    expect(stale).toEqual(
      strategy === "all"
        ? {
            callId: "stale",
            contextRevision: "1",
            result: { status: "refused", text: "denied", artifacts: [] },
          }
        : "revision-conflict",
    );
  },
);
