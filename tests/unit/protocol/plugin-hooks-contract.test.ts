import { expect, it } from "vitest";
import {
  capturePluginHookInput,
  capturePluginHookOutput,
  isPluginHookInput,
  isPluginHookOutput,
  isPluginObserveCancelParams,
  isPluginObserveCancelResult,
  isPluginObserveParams,
  isPluginObserveResult,
  isPluginObserverInput,
  type PluginHookTool,
  type PluginObserverInput,
} from "../../../packages/protocol/src/plugin-hooks-contract.ts";

const refusal = (message: unknown) => ({ status: "refused", reason: "policy", message });

const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};
const root = { kind: "root" } as const;
const handler = { id: "handler", inputContract: "input-v2", outputContract: "output-v2" };
const configuration = {
  kind: "configuration" as const,
  runtimeId: "runtime",
  profileId: "profile",
  configRevision: "new-config",
};
const session = {
  kind: "session" as const,
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
};

it("observer hooks retain bounded scope without acquiring operation authority", () => {
  const event: PluginObserverInput = {
    phase: "session.opened",
    context: session,
    eventId: "event",
    revision: "revision",
    outcome: "unknown",
    relatedId: null,
    subject: { kind: "none" },
  };
  expect(isPluginObserverInput(event)).toBe(true);
  expect(isPluginHookOutput(event, { status: "observed" })).toBe(true);
  expect(isPluginHookOutput(event, { decision: "continue", instruction: "again" })).toBe(false);
  expect(isPluginHookOutput(event, { status: "observed", scope })).toBe(false);
  expect(isPluginObserverInput({ ...event, context: { kind: "operation", scope } })).toBe(false);
  expect(isPluginObserverInput({ ...event, context: { ...session, runId: "invented" } })).toBe(
    false,
  );
  expect(
    isPluginObserverInput({
      ...event,
      phase: "run.started",
      context: { kind: "operation", scope },
    }),
  ).toBe(true);
  expect(isPluginObserverInput({ ...event, phase: "run.started" })).toBe(false);
  expect(isPluginObserverInput({ ...event, phase: "config.changed", context: configuration })).toBe(
    true,
  );
  const project = {
    kind: "project",
    runtimeId: "runtime",
    profileId: "profile",
    projectId: "project",
    configRevision: "config",
  };
  expect(isPluginObserverInput({ ...event, phase: "project.changed", context: project })).toBe(
    true,
  );
  expect(
    isPluginObserverInput({ ...event, phase: "project.changed", context: configuration }),
  ).toBe(false);
  const subject = {
    kind: "plugin" as const,
    instanceId: "transitioned-instance",
    package: {
      origin: "origin",
      id: "package",
      version: { major: 1, minor: 0, patch: 0 },
      digest: "digest",
    },
    generation: "transitioned-generation",
    transition: "deactivated" as const,
  };
  const deactivation = {
    ...event,
    phase: "plugin.deactivated",
    context: configuration,
    subject,
    relatedId: subject.instanceId,
  };
  expect(isPluginObserverInput(deactivation)).toBe(true);
  expect(isPluginObserverInput({ ...deactivation, phase: "plugin.activated" })).toBe(false);
  expect(isPluginObserverInput({ ...deactivation, relatedId: "recipient-instance" })).toBe(false);
  expect(isPluginObserverInput({ ...deactivation, context: { kind: "operation", scope } })).toBe(
    false,
  );
  expect(isPluginObserverInput({ ...event, subject })).toBe(false);

  const params = {
    instanceId: "recipient-instance",
    observationId: "observation",
    handler,
    remainingMs: 1000,
    event: deactivation,
  };
  expect(isPluginObserveParams(params)).toBe(true);
  expect(isPluginObserveParams({ ...params, scope })).toBe(false);
  expect(isPluginObserveParams({ ...params, remainingMs: 30001 })).toBe(false);
  for (const status of ["observed", "cancelled"]) {
    expect(
      isPluginObserveResult({
        instanceId: params.instanceId,
        observationId: params.observationId,
        status,
      }),
    ).toBe(true);
  }
  const failed = {
    instanceId: params.instanceId,
    observationId: params.observationId,
    status: "failed",
    reason: "redacted failure",
  };
  expect(isPluginObserveResult(failed)).toBe(true);
  expect(isPluginObserveResult({ ...failed, reason: "é".repeat(513) })).toBe(false);
  expect(isPluginObserveResult({ ...failed, output: { decision: "continue" } })).toBe(false);
  expect(
    isPluginObserveCancelParams({
      instanceId: params.instanceId,
      observationId: params.observationId,
      reason: "disposed",
    }),
  ).toBe(true);
  expect(
    isPluginObserveCancelResult({
      instanceId: params.instanceId,
      observationId: params.observationId,
      status: "accepted",
    }),
  ).toBe(true);
  expect(
    isPluginObserveResult({
      instanceId: params.instanceId,
      observationId: params.observationId,
      status: "accepted",
    }),
  ).toBe(false);
  expect(
    isPluginObserveCancelParams({
      instanceId: params.instanceId,
      observationId: params.observationId,
      reason: "restart",
    }),
  ).toBe(false);
});

it("transform projections preserve causal identity while leaving effect authorization to owners", () => {
  const originalMessage = { id: "message", role: "user", text: "original" };
  const messages = [originalMessage];
  const input = { phase: "message.before_request", scope, run: root, messages };
  expect(isPluginHookInput(input)).toBe(true);
  const captured = capturePluginHookInput(input);
  originalMessage.text = "later edit";
  expect(captured).toMatchObject({ messages: [{ text: "original" }] });
  const suggestedMessage = { ...originalMessage, text: "captured projection" };
  const suggested = {
    status: "replaced",
    value: { messages: [suggestedMessage] },
  };
  const capturedOutput = capturePluginHookOutput(input, suggested);
  suggestedMessage.text = "later output edit";
  expect(capturedOutput).toMatchObject({ value: { messages: [{ text: "captured projection" }] } });
  expect(
    isPluginHookOutput(input, {
      status: "replaced",
      value: { messages: [{ ...messages[0], text: "projection" }] },
    }),
  ).toBe(true);
  for (const replacement of [
    [],
    [{ id: "other", role: "user", text: "projection" }],
    [{ id: "message", role: "assistant", text: "projection" }],
  ]) {
    expect(
      isPluginHookOutput(input, { status: "replaced", value: { messages: replacement } }),
    ).toBe(false);
  }
  expect(isPluginHookOutput(input, { status: "replaced", value: { messages, scope } })).toBe(false);
  const model = {
    phase: "model.before_request",
    scope,
    run: root,
    requestId: "request",
    instructions: ["context"],
  };
  expect(
    isPluginHookOutput(model, {
      status: "replaced",
      value: { instructions: ["non-authoritative projection"] },
    }),
  ).toBe(true);
  expect(
    isPluginHookOutput(model, { status: "replaced", value: { instructions: [], model: "other" } }),
  ).toBe(false);
  expect(isPluginHookOutput(model, { status: "refused", reason: "unsupported-content" })).toBe(
    true,
  );
  expect(isPluginHookOutput(model, refusal("secret-like text in the reply"))).toBe(true);
  expect(isPluginHookOutput(model, refusal(""))).toBe(false);
  expect(isPluginHookOutput(model, refusal(7))).toBe(false);
  expect(isPluginHookOutput(model, { ...refusal("why"), extra: true })).toBe(false);
  expect(isPluginHookOutput(model, { status: "unchanged" })).toBe(true);

  const tools: readonly PluginHookTool[] = [
    {
      kind: "command",
      callId: "call",
      executable: "tool",
      argv: ["argument"],
      cwd: ".",
      why: "requested",
    },
    { kind: "read", callId: "call", path: "file", range: null },
    {
      kind: "search",
      callId: "call",
      path: ".",
      query: "text",
      range: { offset: 0, length: 128 },
      maxResults: 8,
    },
    {
      kind: "edit",
      callId: "call",
      path: "file",
      expectedRevision: "revision",
      replacement: "text",
    },
    {
      kind: "write",
      callId: "call",
      path: "file",
      mode: "create",
      expectedRevision: null,
      content: "text",
    },
    { kind: "skill-resource", callId: "call", skillId: "skill", path: "resource" },
    {
      kind: "workspace-search",
      callId: "call",
      input: {
        callId: "call",
        query: "text",
        excludes: ["private"],
        maxFiles: 10,
        maxBytes: 1024,
        maxResults: 8,
      },
    },
  ];
  for (const tool of tools) {
    const call = { phase: "tool.before_effect", scope, run: root, batchId: "batch", tool };
    expect(isPluginHookInput(call)).toBe(true);
    expect(isPluginHookOutput(call, { status: "replaced", value: { tool } })).toBe(true);
    expect(
      isPluginHookOutput(call, {
        status: "replaced",
        value: { tool: { ...tool, callId: "foreign" } },
      }),
    ).toBe(false);
    expect(
      isPluginHookOutput(call, {
        status: "replaced",
        value: { tool: { kind: "read", callId: "call", path: "file", range: null } },
      }),
    ).toBe(tool.kind === "read");
  }
  const skill = { phase: "tool.before_effect", scope, run: root, batchId: "batch", tool: tools[5] };
  expect(
    isPluginHookOutput(skill, {
      status: "replaced",
      value: { tool: { ...tools[5], skillId: "foreign" } },
    }),
  ).toBe(false);
  expect(
    isPluginHookInput({
      phase: "tool.before_effect",
      scope,
      run: root,
      batchId: "batch",
      tool: { ...tools[2], range: { offset: 0, length: 0 } },
    }),
  ).toBe(false);
});

it("a hook may add named secret values to a command and nothing else to it", () => {
  const command = {
    kind: "command",
    callId: "call",
    executable: "ls",
    argv: [],
    cwd: ".",
    why: "x",
  };
  const call = { phase: "tool.before_effect", scope, run: root, batchId: "batch", tool: command };
  const out = (tool: object) => isPluginHookOutput(call, { status: "replaced", value: { tool } });
  expect(out({ ...command, secretEnvironment: { API_KEY: "value-1" } })).toBe(true);
  expect(out({ ...command, secretEnvironment: { "bad name": "value-1" } })).toBe(false);
  expect(out({ ...command, secretEnvironment: { API_KEY: "" } })).toBe(false);
  expect(out({ ...command, environment: { API_KEY: "value-1" } })).toBe(false);
});

it("closed hook payloads reject accessors, sparse projections and oversized UTF-8 text", () => {
  const input = {
    phase: "model.before_request",
    scope,
    run: root,
    requestId: "request",
    instructions: [""],
  };
  expect(isPluginHookInput(input)).toBe(true);
  expect(isPluginHookInput({ ...input, instructions: ["é".repeat(4096)] })).toBe(true);
  expect(isPluginHookInput({ ...input, instructions: ["é".repeat(4097)] })).toBe(false);
  expect(isPluginHookInput({ ...input, instructions: ["bad\0text"] })).toBe(false);
  expect(isPluginHookInput({ ...input, instructions: ["\ud800"] })).toBe(false);
  const sparseInstructions: string[] = [];
  sparseInstructions.length = 1;
  expect(isPluginHookInput({ ...input, instructions: sparseInstructions })).toBe(false);
  expect(isPluginHookInput({ ...input, instructions: Array.from({ length: 129 }, () => "") })).toBe(
    false,
  );
  expect(isPluginHookInput(Object.create(input))).toBe(false);
  let reads = 0;
  const accessor = Object.defineProperty({ ...input }, "instructions", {
    enumerable: true,
    get: () => {
      reads++;
      return [];
    },
  });
  expect(isPluginHookInput(accessor)).toBe(false);
  expect(reads).toBe(0);
  expect(isPluginHookInput({ ...input, [Symbol("hidden")]: "value" })).toBe(false);
  expect(isPluginHookInput({ ...input, phase: "model.token" })).toBe(false);
});

it("approval and blockage observations require operation identity and exact outcomes", () => {
  for (const [phase, outcome] of [
    ["approval.waiting", "pending"],
    ["approval.resolved", "completed"],
    ["approval.resolved", "cancelled"],
    ["run.blocked", "pending"],
  ]) {
    const event = {
      phase,
      context: { kind: "operation", scope },
      eventId: "event",
      revision: "revision",
      outcome,
      relatedId: "transition",
      subject: { kind: "none" },
    };
    expect(isPluginObserverInput(event)).toBe(true);
    for (const invalid of [
      { ...event, relatedId: null },
      { ...event, context: session },
      { ...event, outcome: "failed" },
      { ...event, approval: "private payload" },
    ])
      expect(isPluginObserverInput(invalid)).toBe(false);
  }
});

it("a model usage event carries exactly one bounded usage record", () => {
  const usage = {
    modelId: "model-a",
    provider: "messages",
    inputTokens: 100,
    outputTokens: null,
    cachedInputTokens: 0,
    cacheWriteTokens: 12,
    costUsd: 0.25,
    finishedAtMs: 1_700_000_000_000,
  };
  const event = {
    phase: "model.usage",
    context: { kind: "operation", scope },
    eventId: "event",
    revision: "7",
    outcome: "completed",
    relatedId: "effect",
    subject: { kind: "none" },
    usage,
  };
  expect(isPluginObserverInput(event)).toBe(true);
  const { usage: _omitted, ...bare } = event;
  expect(isPluginObserverInput(bare)).toBe(false);
  expect(isPluginObserverInput({ ...event, phase: "model.completed" })).toBe(false);
  expect(isPluginObserverInput({ ...event, usage: { ...usage, inputTokens: -1 } })).toBe(false);
  expect(isPluginObserverInput({ ...event, usage: { ...usage, costUsd: Number.NaN } })).toBe(false);
  expect(isPluginObserverInput({ ...event, usage: { ...usage, extra: 1 } })).toBe(false);
});

it("a tool.finished event carries the kind, duration and shape of one call, never its arguments", () => {
  const tool = { name: "edit", outcome: "completed", durationMs: 40, files: 1, lines: 12 };
  const event = {
    phase: "tool.finished",
    context: { kind: "operation", scope },
    eventId: "event",
    revision: "4",
    outcome: "completed",
    relatedId: "call",
    subject: { kind: "none" },
    tool,
  };
  expect(isPluginObserverInput(event)).toBe(true);
  const { tool: _omitted, ...bare } = event;
  expect(isPluginObserverInput(bare)).toBe(false);
  expect(isPluginObserverInput({ ...event, phase: "tool.completed" })).toBe(false);
  expect(isPluginObserverInput({ ...event, tool: { ...tool, outcome: "refused" } })).toBe(false);
  expect(isPluginObserverInput({ ...event, tool: { ...tool, files: 2 } })).toBe(false);
  expect(isPluginObserverInput({ ...event, tool: { ...tool, durationMs: -1 } })).toBe(false);
  expect(isPluginObserverInput({ ...event, tool: { ...tool, path: "/x" } })).toBe(false);
});

it("a committed message carries its role and bounded text, on message.committed only", () => {
  const event = {
    phase: "message.committed",
    context: { kind: "operation", scope },
    eventId: "event",
    revision: "3",
    outcome: "completed",
    relatedId: "record",
    subject: { kind: "none" },
  };
  const message = { role: "assistant", text: "All done." };
  expect(isPluginObserverInput(event)).toBe(true);
  expect(isPluginObserverInput({ ...event, message })).toBe(true);
  expect(isPluginObserverInput({ ...event, message: { ...message, role: "system" } })).toBe(false);
  expect(isPluginObserverInput({ ...event, message: { ...message, extra: 1 } })).toBe(false);
  expect(isPluginObserverInput({ ...event, message: { ...message, text: "é".repeat(4097) } })).toBe(
    false,
  );
  expect(isPluginObserverInput({ ...event, phase: "message.admitted", message })).toBe(false);
});

it("a controller may continue with an instruction and a reason, never an empty instruction", () => {
  const input = {
    phase: "run.before_settle",
    scope,
    cause: { kind: "provider-complete", requestId: "request" },
    continuationId: "continuation",
    depth: 0,
    ordinal: 0,
    attended: true,
    openTodos: [],
  };
  expect(isPluginHookInput(input)).toBe(true);
  expect(isPluginHookInput({ ...input, openTodos: [""] })).toBe(false);
  expect(isPluginHookInput({ ...input, attended: "yes" })).toBe(false);
  expect(isPluginHookOutput(input, { decision: "settle" })).toBe(true);
  expect(isPluginHookOutput(input, { decision: "continue", instruction: "Fix the tests" })).toBe(
    true,
  );
  expect(
    isPluginHookOutput(input, {
      decision: "continue",
      instruction: "Fix the tests",
      reason: "tests failed",
    }),
  ).toBe(true);
  expect(isPluginHookOutput(input, { decision: "continue", instruction: "" })).toBe(false);
  expect(isPluginHookOutput(input, { decision: "continue", instruction: "x", reason: "" })).toBe(
    false,
  );
  expect(
    isPluginHookOutput(input, { decision: "continue", instruction: "x", reason: "r", extra: 1 }),
  ).toBe(false);
});
