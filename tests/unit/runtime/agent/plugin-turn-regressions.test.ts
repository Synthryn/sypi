import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { managedPluginToolFixture } from "../../../helpers/plugin-tools.ts";
import { object, startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { resolvePluginCustomization } from "../../../../packages/runtime/src/profiles/customization.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { captureProviderRequestContext } from "../../../../packages/runtime/src/context/request-context.ts";
import { appendAdmittedUserMessage } from "../../../../packages/runtime/src/context/request-conversation.ts";
import { runPluginTurn } from "../../../../packages/runtime/src/agent/plugin-turn.ts";
import {
  bindCompactionHost,
  type ContextReadback,
} from "../../../../packages/runtime/src/context/compaction.ts";
import { bindRequestTransforms } from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import type {
  ProviderPrepareInput,
  TurnMessage,
} from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import type { PluginTransformInput } from "../../../../packages/protocol/src/plugin-hooks-contract.ts";
import type { PluginInvocationResult } from "../../../../packages/runtime/src/plugins/process-host.ts";
import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";
import { isTurnMessage } from "../../../../packages/protocol/src/plugin-turn-validation.ts";

import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import { parseMcpServerSetting } from "../../../../packages/runtime/src/mcp/settings.ts";
import { consentMcpTools } from "../../../../packages/runtime/src/mcp/tool-consent.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
const selector = (contributionId: string) => ({
  origin: "fixture",
  packageId: "route",
  contributionId,
});
async function fixture(loop: boolean, compact = false) {
  const plugin = await managedPluginToolFixture();
  const journal = await openJournal(join(plugin.root, "turn.sqlite"));
  writeFileSync(join(plugin.root, "workspace", "missing.txt"), "read control");
  const profiles = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile",
        {
          status: "available",
          definition: {
            id: "profile",
            displayName: "Profile",
            revision: "saved",
            sections: {
              instructions: { local: { text: "PROFILE_INSTRUCTION_SENTINEL" } },
              ...(compact
                ? {
                    context: {
                      local: {
                        method: "truncate",
                        boundary: "next-request",
                        warningThreshold: 80,
                      },
                    },
                  }
                : {}),
              pluginConfiguration: {
                local: {
                  hostSelections: {
                    loop: loop
                      ? { kind: "extension", selector: selector("loop") }
                      : { kind: "core" },
                    tools: [],
                  },
                },
              },
              ...(!loop || compact
                ? {
                    authReferences: {
                      local: {
                        providerChoice: {
                          kind: "extension",
                          bindingId: "account",
                          selector: selector("provider"),
                        },
                      },
                    },
                  }
                : {}),
            },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: {
        kind: "object",
        fields: { providerChoice: { kind: "customization", selection: "provider" } },
      },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const { scope } = plugin;
  const identity = {
    runtimeId: scope.runtimeId,
    historyId: scope.historyId,
    sessionId: scope.sessionId,
  };
  const execution = {
    profileId: scope.profileId,
    runId: scope.runId,
    generation: scope.generation,
    configRevision: scope.configRevision,
  };
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: join(plugin.root, "workspace"),
    profiles,
    journal,
    generations: plugin.generations,
    policy: { grants: [{ id: "files", directory: ".", operations: ["read", "edit"] }] },
    owner: {
      requestEdit: async () => ({ approvalId: "edit" }),
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
    captureCustomization: (snapshot) =>
      resolvePluginCustomization(
        snapshot.profile,
        plugin.dispatcher.discover({ profileId: "profile" }),
      ),
  });
  const submit = createClientSubmitHandler({
    runtime,
    trusted: { identity, execution, clientId: "client" },
  });
  const admit = async (sequenceId: string) => {
    const result = await submit(
      encodeRpcRequest("client.session.submit", sequenceId, {
        sequenceId,
        payload: { text: "Run requested tool" },
        selectionRevision: issueClientSelectionToken({ identity, execution, clientId: "client" }),
      }),
    );
    if (!result.admitted) throw new Error(new TextDecoder().decode(result.response));
    return startAdmitted(journal, result.admitted);
  };
  return {
    plugin,
    journal,
    admit,
    async close() {
      await journal.close();
      await plugin.close();
    },
  };
}
function messageResponse(
  tool: boolean | { id: string; name: string; input: Record<string, unknown> } = false,
  text = "answer",
) {
  const block =
    typeof tool === "object"
      ? { type: "tool_use", ...tool }
      : tool
        ? {
            type: "tool_use",
            id: "command-call",
            name: "command",
            input: {
              executable: process.execPath,
              argv: ["-e", "process.stdout.write('command ran')"],
              cwd: ".",
              why: "Run permitted test command",
            },
          }
        : { type: "text", text };
  const events = [
    {
      type: "message_start",
      message: {
        id: "reply",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: tool ? { ...block, input: {} } : block,
    },
    ...("input" in block
      ? [
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
          },
        ]
      : []),
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it.each([true, false])(
  "host command context permits consent then execution (plugin loop=%s)",
  async (loop) => {
    const f = await fixture(loop);
    const original = f.plugin.dispatcher.invokeCustomization.bind(f.plugin.dispatcher);
    const invoke = vi
      .spyOn(f.plugin.dispatcher, "invokeCustomization")
      .mockImplementation(async (...args) => {
        if (args[4] !== "loop") return original(...args);
        const turn = args[6];
        if (!turn) throw new Error("missing turn service");
        const result = await turn.tool(
          {
            kind: "tool.call",
            turnId: turn.snapshot.turnId,
            callId: "loop-command",
            tool: { kind: "core", id: "command" },
            arguments: {
              executable: process.execPath,
              argv: ["-e", "process.stdout.write('command ran')"],
              cwd: ".",
              why: "Run permitted test command",
            },
          },
          new AbortController().signal,
        );
        return {
          status: "completed",
          output: { status: "completed", finalText: JSON.stringify(result) },
        };
      });
    try {
      const admitted = await f.admit("command");
      const owner = new RuntimeCommandExecutionOwner({
        workspaceRoot: join(f.plugin.root, "workspace"),
        originalsDirectory: join(f.plugin.root, "originals"),
        policy: { grants: [{ id: "node", executable: process.execPath, directory: "." }] },
      });
      let approvals = 0;
      const commandExecutor = owner.createTurnExecutor({
        admitted,
        journal: f.journal,
        approval: owner.approvalOptions(undefined),
        requestUserApproval: (prompt) => {
          approvals++;
          return { status: "approved", binding: prompt.bindings.decision };
        },
      });
      let sends = 0;
      const result = await runPluginTurn({
        admitted,
        journal: f.journal,
        dispatcher: f.plugin.dispatcher,
        tools: [],
        commandExecutor,
        provider: "messages",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        maxModelRequests: 3,
        fetcher: async () => messageResponse(++sends === 1),
      });
      expect(result.status).toBe("completed");
      expect(approvals).toBe(1);
      const next = await f.admit("inspect-command");
      await appendAdmittedUserMessage(f.journal, next);
      const records = await f.journal.conversation.captureRequestCut({
        ...next.admission.scope,
        profileId: next.execution.profileId,
        requestId: "inspect-command",
        providerId: "messages",
        accountBindingId: "account",
      });
      expect(JSON.stringify(records.records)).toContain("command ran");
    } finally {
      invoke.mockRestore();
      await f.close();
    }
  },
);

it.each([
  "responses",
  "messages",
  "chat-completions",
  "generate-content",
  "bedrock-converse",
] as const)("plugin loop receives profile and Skill instructions for %s", async (provider) => {
  const f = await fixture(true);
  const snapshots: unknown[] = [];
  const invoke = vi
    .spyOn(f.plugin.dispatcher, "invokeCustomization")
    .mockImplementation(async (...args) => {
      snapshots.push(args[1]);
      return { status: "completed", output: { status: "completed", finalText: "done" } };
    });
  try {
    const admitted = await f.admit(provider);
    const withSkills = {
      ...admitted,
      skillInstructions: {
        ...admitted.skillInstructions,
        skills: [
          {
            skillId: "skill",
            instructions: "SKILL_INSTRUCTION_SENTINEL",
            execution: admitted.execution,
            source: {
              rootDirectory: ".",
              skillDirectory: "skill",
              skillFile: "skill/SKILL.md",
              grantId: "files",
              grantDirectory: ".",
              fileIdentity: { device: "1", inode: "1" },
              directoryIdentity: { device: "1", inode: "2" },
            },
          },
        ],
      },
    };
    const result = await runPluginTurn({
      admitted: withSkills,
      journal: f.journal,
      dispatcher: f.plugin.dispatcher,
      tools: [],
      provider,
      selection: {
        accountId: "account",
        apiKey: "synthetic-key",
        model: "synthetic-model",
        region: "us-east-1",
      },
      maxOutputTokens: 32,
      maxModelRequests: 1,
    });
    expect(result.status).toBe("completed");
    expect(JSON.stringify(snapshots)).toContain("PROFILE_INSTRUCTION_SENTINEL");
    expect(JSON.stringify(snapshots)).toContain("SKILL_INSTRUCTION_SENTINEL");
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});

it("Generate Content tool persistence permits a subsequent request and admission", async () => {
  const f = await fixture(true);
  const invoke = vi
    .spyOn(f.plugin.dispatcher, "invokeCustomization")
    .mockImplementation(async (...args) => {
      const turn = args[6];
      if (!turn) throw new Error("missing turn service");
      await turn.tool(
        {
          kind: "tool.call",
          turnId: turn.snapshot.turnId,
          callId: "read-call",
          tool: { kind: "core", id: "read" },
          arguments: { path: "missing.txt", range: null },
        },
        new AbortController().signal,
      );
      return { status: "completed", output: { status: "completed", finalText: "done" } };
    });
  try {
    const admitted = await f.admit("generate");
    expect(
      await runPluginTurn({
        admitted,
        journal: f.journal,
        dispatcher: f.plugin.dispatcher,
        tools: [],
        provider: "generate-content",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        maxModelRequests: 1,
      }),
    ).toEqual({ status: "completed", text: "done" });
    const next = await f.admit("next");
    await appendAdmittedUserMessage(f.journal, next);
    const context = await captureProviderRequestContext({
      journal: f.journal,
      admitted: next,
      requestId: "next-request",
      provider: "generate-content",
      accountBindingId: "account",
      apiKey: "synthetic-key",
      model: "synthetic-model",
    });
    expect(context.fields["contents"]).toEqual(
      expect.arrayContaining([
        {
          role: "model",
          parts: [
            {
              functionCall: {
                id: "read-call",
                name: "read",
                args: { path: "missing.txt", range: null },
              },
            },
          ],
        },
        expect.objectContaining({
          role: "user",
          parts: [
            expect.objectContaining({
              functionResponse: expect.objectContaining({ id: "read-call", name: "read" }),
            }),
          ],
        }),
      ]),
    );
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});

it("answers a plugin model's wrong tool call with the reason instead of ending the turn", async () => {
  const f = await fixture(true);
  const invoke = vi
    .spyOn(f.plugin.dispatcher, "invokeCustomization")
    .mockImplementation(async (...args) => {
      const turn = args[6];
      if (!turn) throw new Error("missing turn service");
      const answer = await turn.tool(
        {
          kind: "tool.call",
          turnId: turn.snapshot.turnId,
          callId: "bad-call",
          tool: { kind: "core", id: "read" },
          arguments: { wrong: true },
        },
        new AbortController().signal,
      );
      expect(answer).toMatchObject({ result: { status: "refused" } });
      return { status: "completed", output: { status: "completed", finalText: "done" } };
    });
  try {
    expect(
      await runPluginTurn({
        admitted: await f.admit("generate"),
        journal: f.journal,
        dispatcher: f.plugin.dispatcher,
        tools: [],
        provider: "generate-content",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        maxModelRequests: 1,
      }),
    ).toEqual({ status: "completed", text: "done" });
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});

it("extension model preparation offers consent and blocks an irreducible active span", async () => {
  const f = await fixture(true);
  const states: ContextReadback[] = [];
  let decisions = 0;
  let fetches = 0;
  bindCompactionHost(f.journal, {
    limits: () => ({
      contextWindow: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "unknown",
    }),
    publish: (state) => states.push(state),
    decide: async () => {
      decisions++;
      return "once";
    },
  });
  const admitted = await f.admit("active-span");
  const invoke = vi
    .spyOn(f.plugin.dispatcher, "invokeCustomization")
    .mockImplementation(async (...args) => {
      const turn = args[6];
      if (!turn) throw new Error("missing turn service");
      for (let index = 0; index < 128; index++)
        await f.journal.conversation.appendRecord({
          ...admitted.admission.scope,
          profileId: admitted.execution.profileId,
          recordId: `active-${index}`,
          kind: "assistant-message",
          content: { text: `Completed active step ${index}` },
          provider: { providerId: "messages", accountBindingId: "account" },
        });
      await turn.model(
        {
          kind: "model.request",
          turnId: turn.snapshot.turnId,
          contextRevision: turn.snapshot.contextRevision,
          messages: turn.snapshot.conversation,
          tools: [],
          options: { effort: null, maxOutputTokens: 32 },
        },
        new AbortController().signal,
      );
      throw new Error("irreducible request dispatched");
    });
  try {
    const outcome = await runPluginTurn({
      admitted,
      journal: f.journal,
      dispatcher: f.plugin.dispatcher,
      tools: [],
      provider: "messages",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
      maxOutputTokens: 32,
      maxModelRequests: 1,
      fetcher: async () => {
        fetches++;
        return messageResponse();
      },
    });
    expect(outcome.status).toBe("context-unavailable");
    expect(decisions).toBe(1);
    expect(fetches).toBe(0);
    expect(
      states.find((state) => state.state === "awaiting-consent")?.capacity.conversation?.records,
    ).toBe(129);
    expect(states.at(-1)).toMatchObject({
      state: "blocked",
      reason: expect.stringContaining("Hand off or fork; compacting again will not help"),
    });
    expect(
      await f.journal.compaction.latest({
        ...admitted.admission.scope,
        profileId: admitted.execution.profileId,
      }),
    ).toBeUndefined();
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});

it.each([false, true])(
  "compaction preserves exactly-once transforms and bounds prepared text (expanded=%s)",
  async (expanded) => {
    const f = await fixture(true, true);
    const base = await f.admit("transformed-compaction");
    if (!base.customization) throw new Error("missing customization");
    const binding = base.customization.bindings[0];
    if (!binding) throw new Error("missing binding");
    const hooks = [
      { id: "redact-instructions", phase: "model.before_request" as const },
      { id: "redact-messages", phase: "message.before_request" as const },
    ];
    const admitted = {
      ...base,
      customization: {
        ...base.customization,
        bindings: [
          ...base.customization.bindings,
          ...hooks.map(({ id }) => ({
            ...binding,
            registrationId: id,
            key: { ...binding.key, contributionId: id },
          })),
        ],
      },
    };
    const descriptor = f.plugin.dispatcher.customizationDescriptor.bind(f.plugin.dispatcher);
    const descriptors = vi
      .spyOn(f.plugin.dispatcher, "customizationDescriptor")
      .mockImplementation((runId, reference) => {
        const hook = hooks.find(({ id }) => id === reference.registrationId);
        return hook
          ? {
              kind: "transforming-hook",
              contributionId: hook.id,
              phase: hook.phase,
              handler: {
                id: hook.id,
                inputContract: "hook-input-v1",
                outputContract: "hook-output-v1",
              },
            }
          : descriptor(runId, reference);
      });
    const transformed: string[] = [];
    const invoke = vi
      .spyOn(f.plugin.dispatcher, "invokeCustomization")
      .mockImplementation(async (...args): Promise<PluginInvocationResult> => {
        if (args[4] === "transform") {
          const input = args[1] as unknown as PluginTransformInput;
          transformed.push(input.phase);
          return {
            status: "completed",
            output:
              input.phase === "model.before_request"
                ? { status: "replaced", value: { instructions: ["REDACTED_INSTRUCTIONS"] } }
                : input.phase === "message.before_request"
                  ? {
                      status: "replaced",
                      value: {
                        messages: input.messages.map((message) => ({
                          ...message,
                          text: message.text.replace("Run requested tool", "REDACTED_USER"),
                        })),
                      },
                    }
                  : { status: "unchanged" },
          };
        }
        if (args[4] === "prepare") {
          const request = args[1] as unknown as ProviderPrepareInput;
          return {
            status: "completed",
            output: {
              modelId: request.modelId,
              options: { ...request.options },
              messages: request.messages.map((message) =>
                message.kind === "user"
                  ? {
                      ...message,
                      text: `${message.text} [prepared]${expanded ? " expansion".repeat(600) : ""}`,
                    }
                  : message,
              ),
            } as unknown as PluginHostJson,
          };
        }
        if (args[4] === "complete") {
          return {
            status: "completed",
            output: { output: [{ kind: "assistant", text: "answer" }] },
          };
        }
        const turn = args[6];
        if (!turn) throw new Error("missing turn service");
        await turn.model(
          {
            kind: "model.request",
            turnId: turn.snapshot.turnId,
            contextRevision: turn.snapshot.contextRevision,
            messages: turn.snapshot.conversation,
            tools: [],
            options: { effort: null, maxOutputTokens: 32 },
          },
          new AbortController().signal,
        );
        return { status: "completed", output: { status: "completed", finalText: "done" } };
      });
    const states: ContextReadback[] = [];
    let preflights = 0;
    bindCompactionHost(f.journal, {
      limits: () => ({
        contextWindow: ++preflights === 1 ? null : 1500,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "test",
      }),
      publish: (state) => states.push(state),
      decide: async () => "once",
    });
    const requests: unknown[] = [];
    try {
      bindRequestTransforms(admitted, f.plugin.dispatcher);
      await f.journal.conversation.appendRecord({
        ...admitted.admission.scope,
        profileId: admitted.execution.profileId,
        recordId: "older-context",
        kind: "assistant-message",
        content: { text: "Older completed conversation. ".repeat(240) },
        provider: { providerId: "messages", accountBindingId: "account" },
      });
      const result = await runPluginTurn({
        admitted,
        journal: f.journal,
        dispatcher: f.plugin.dispatcher,
        tools: [],
        provider: "messages",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        maxModelRequests: 1,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("missing request body");
          requests.push(JSON.parse(init.body));
          return messageResponse();
        },
      });
      expect(result).toEqual(
        expanded ? { status: "context-unavailable" } : { status: "completed", text: "done" },
      );
      expect(states.filter((state) => state.state === "committed")).toHaveLength(1);
      const transformedRequest = expect.objectContaining({
        system: "REDACTED_INSTRUCTIONS",
        messages: expect.arrayContaining([
          { role: "user", content: "REDACTED_USER [prepared]" },
          {
            role: "assistant",
            content: expect.stringContaining("Derived context"),
          },
        ]),
      });
      expect(requests).toEqual(expanded ? [] : [transformedRequest]);
      const sent = JSON.stringify(requests);
      expect(sent).not.toContain("PROFILE_INSTRUCTION_SENTINEL");
      expect(sent).not.toContain("Run requested tool");
      expect(sent).not.toContain("Older completed conversation.");
      expect(transformed).toEqual(["model.before_request", "message.before_request"]);
    } finally {
      invoke.mockRestore();
      descriptors.mockRestore();
      await f.close();
    }
  },
);

it("compaction keeps native tool call and result identities on the wire", async () => {
  const f = await fixture(true, true);
  const admitted = await f.admit("typed-continuation");
  const original = f.plugin.dispatcher.invokeCustomization.bind(f.plugin.dispatcher);
  const invoke = vi
    .spyOn(f.plugin.dispatcher, "invokeCustomization")
    .mockImplementation(async (...args) => {
      if (args[4] !== "loop") return original(...args);
      const turn = args[6];
      if (!turn) throw new Error("missing turn service");
      const call = {
        kind: "tool.call" as const,
        turnId: turn.snapshot.turnId,
        callId: "retained-read",
        tool: { kind: "core" as const, id: "read" },
        arguments: { path: "missing.txt", range: null },
      };
      const result = await turn.tool(call, new AbortController().signal);
      if (!("result" in result)) throw new Error("missing tool result");
      const continuation: TurnMessage[] = [
        ...turn.snapshot.conversation,
        { kind: "tool-call", callId: call.callId, tool: call.tool, arguments: call.arguments },
        { kind: "tool-result", callId: call.callId, result: result.result },
      ];
      await turn.model(
        {
          kind: "model.request",
          turnId: turn.snapshot.turnId,
          contextRevision: turn.snapshot.contextRevision,
          messages: continuation,
          tools: [call.tool],
          options: { effort: null, maxOutputTokens: 32 },
        },
        new AbortController().signal,
      );
      return { status: "completed", output: { status: "completed", finalText: "done" } };
    });
  let assessments = 0;
  const states: ContextReadback[] = [];
  bindCompactionHost(f.journal, {
    limits: () => ({
      contextWindow: ++assessments === 1 ? null : 3000,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "test",
    }),
    publish: (state) => states.push(state),
    decide: async () => "once",
  });
  const requests: unknown[] = [];
  try {
    await f.journal.conversation.appendRecord({
      ...admitted.admission.scope,
      profileId: admitted.execution.profileId,
      recordId: "older-context",
      kind: "assistant-message",
      content: { text: "Older complete group. ".repeat(600) },
      provider: { providerId: "messages", accountBindingId: "account" },
    });
    expect(
      await runPluginTurn({
        admitted,
        journal: f.journal,
        dispatcher: f.plugin.dispatcher,
        tools: [],
        provider: "messages",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        maxModelRequests: 1,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("missing request body");
          requests.push(JSON.parse(init.body));
          return messageResponse();
        },
      }),
    ).toEqual({ status: "completed", text: "done" });
    expect(states.filter((state) => state.state === "committed")).toHaveLength(1);
    expect(requests).toEqual([
      expect.objectContaining({
        messages: expect.arrayContaining([
          {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "retained-read",
                name: "read",
                input: { path: "missing.txt", range: null },
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "retained-read",
                content: expect.stringContaining("read control"),
              },
            ],
          },
        ]),
      }),
    ]);
    expect(JSON.stringify(requests)).not.toContain("Older complete group");
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});

it.each([false, true])(
  "send unchanged survives the final capacity check unless expanded (expanded=%s)",
  async (expanded) => {
    const f = await fixture(true, true);
    const admitted = await f.admit("send-unchanged");
    const original = f.plugin.dispatcher.invokeCustomization.bind(f.plugin.dispatcher);
    const invoke = vi
      .spyOn(f.plugin.dispatcher, "invokeCustomization")
      .mockImplementation(async (...args) => {
        if (args[4] === "prepare" && expanded) {
          const request = args[1] as unknown as ProviderPrepareInput;
          return {
            status: "completed",
            output: {
              modelId: request.modelId,
              options: request.options,
              messages: [...request.messages, { kind: "assistant", text: "new expansion" }],
            } as unknown as PluginHostJson,
          };
        }
        if (args[4] !== "loop") return original(...args);
        const turn = args[6];
        if (!turn) throw new Error("missing turn service");
        await turn.model(
          {
            kind: "model.request",
            turnId: turn.snapshot.turnId,
            contextRevision: turn.snapshot.contextRevision,
            messages: turn.snapshot.conversation,
            tools: [],
            options: { effort: null, maxOutputTokens: 32 },
          },
          new AbortController().signal,
        );
        return { status: "completed", output: { status: "completed", finalText: "done" } };
      });
    let assessments = 0;
    let decisions = 0;
    bindCompactionHost(f.journal, {
      limits: () => ({
        contextWindow: ++assessments === 1 ? null : 200,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "test",
      }),
      publish() {},
      decide: async () => {
        decisions++;
        return "send-unchanged";
      },
    });
    let requests = 0;
    try {
      await f.journal.conversation.appendRecord({
        ...admitted.admission.scope,
        profileId: admitted.execution.profileId,
        recordId: "older-context",
        kind: "assistant-message",
        content: { text: "Older complete group. ".repeat(100) },
        provider: { providerId: "messages", accountBindingId: "account" },
      });
      expect(
        await runPluginTurn({
          admitted,
          journal: f.journal,
          dispatcher: f.plugin.dispatcher,
          tools: [],
          provider: "messages",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
          maxOutputTokens: 32,
          maxModelRequests: 1,
          fetcher: async () => {
            requests++;
            return messageResponse();
          },
        }),
      ).toEqual(
        expanded ? { status: "context-unavailable" } : { status: "completed", text: "done" },
      );
      expect(decisions).toBe(1);
      expect(requests).toBe(expanded ? 0 : 1);
    } finally {
      invoke.mockRestore();
      await f.close();
    }
  },
);

it.each([
  { loop: false, strategy: "on-demand" as const },
  { loop: true, strategy: "on-demand" as const },
  { loop: false, strategy: "all" as const },
  { loop: true, strategy: "all" as const },
])(
  "extension publication survives consent and legacy stale calls continue (%j)",
  async ({ loop, strategy }) => {
    const f = await fixture(loop);
    const admitted = await f.admit("discovery");
    const remote = await httpRevisionFixture("2026-07-28", {
      tools: () => [
        {
          name: "lookup",
          inputSchema: {
            type: "object",
            properties: {},
            required: [],
            additionalProperties: false,
          },
        },
      ],
    });
    const setting = parseMcpServerSetting({
      id: "peer",
      name: "Discovery",
      enabled: true,
      discovery: { strategy },
      transport: { kind: "remote", url: remote.endpoint, protocolVersion: "2026-07-28" },
    });
    const mcp = new McpConnectionRuntime({
      workspaceIdentity: join(f.plugin.root, "workspace"),
      settings: () => ({
        revision: 1,
        servers: { peer: { definition: setting, source: "profile" } },
      }),
      launch: async () => {
        throw new Error("remote fixture cannot launch");
      },
    });
    const requests: ProviderPrepareInput[] = [];
    const original = f.plugin.dispatcher.invokeCustomization.bind(f.plugin.dispatcher);
    let completed = 0;
    const hiddenTarget = { kind: "mcp" as const, selectionId: "", toolId: "lookup" };
    const searchTarget = {
      kind: "mcp" as const,
      selectionId: "search_mcp_tools",
      toolId: "search_mcp_tools",
    };
    const calls = (round: number): TurnMessage[] =>
      strategy === "all"
        ? round < 4
          ? [
              {
                kind: "tool-call",
                callId: round === 1 ? "allowed" : `stale-${round}`,
                tool: hiddenTarget,
                arguments: {},
              },
            ]
          : [{ kind: "assistant", text: "done" }]
        : round === 1
          ? [
              {
                kind: "tool-call",
                callId: "search",
                tool: searchTarget,
                arguments: { query: "lookup" },
              },
              { kind: "tool-call", callId: "too-early", tool: hiddenTarget, arguments: {} },
            ]
          : round === 2
            ? [{ kind: "tool-call", callId: "allowed", tool: hiddenTarget, arguments: {} }]
            : [{ kind: "assistant", text: "done" }];
    const invoke = vi
      .spyOn(f.plugin.dispatcher, "invokeCustomization")
      .mockImplementation(async (...args): Promise<PluginInvocationResult> => {
        if (args[4] === "prepare") requests.push(args[1] as unknown as ProviderPrepareInput);
        if (args[4] === "complete") {
          const result = await original(...args);
          const round = ++completed;
          if (strategy === "all" && round === 2)
            await mcp.disconnect(admitted.execution.profileId, "peer");
          if (strategy === "all") return result;
          return {
            ...result,
            status: "completed",
            output: { output: calls(round) } as unknown as PluginHostJson,
          };
        }
        if (args[4] !== "loop") return original(...args);
        const turn = args[6];
        if (!turn) throw new Error("missing turn service");
        expect(turn.snapshot.tools.some((tool) => tool.alias === hiddenTarget.selectionId)).toBe(
          strategy === "all",
        );
        const signal = new AbortController().signal;
        const release = f.plugin.dispatcher.turns.bind("discovery-loop", turn);
        const backendContext: EffectBackendContext = {
          occurrence: {
            instance: f.plugin.instance,
            operationId: "discovery-loop",
            runId: admitted.execution.runId,
            permissionMode: "declared",
            requestedCapabilities: ["model.request", "tool.call"],
            permissionCeiling: ["model.request", "tool.call"],
            deadline: performance.now() + 10000,
            purpose: "invocation",
            admittedConfig: {},
            registryLease: "discovery-loop",
          },
          occurrenceId: "discovery-loop",
          actionId: "call",
          actionRevision: "1",
          signal,
          deadline: performance.now() + 10000,
          assertCurrent() {},
        };
        const conversation = [...turn.snapshot.conversation];
        const staleResults: unknown[] = [];
        try {
          for (let round = 1; round <= (strategy === "all" ? 4 : 3); round++) {
            const response = await turn.model(
              {
                kind: "model.request",
                turnId: turn.snapshot.turnId,
                contextRevision: turn.snapshot.contextRevision,
                messages: conversation,
                tools: turn.snapshot.tools.map((tool) => tool.target),
                options: { effort: null, maxOutputTokens: 32 },
              },
              signal,
            );
            if (!("output" in response)) throw new Error("missing output");
            conversation.push(...response.output);
            if (strategy === "all" && round === 2)
              await mcp.disconnect(admitted.execution.profileId, "peer");
            for (const call of strategy === "all" ? response.output : calls(round)) {
              if (call.kind !== "tool-call") continue;
              const effect = {
                kind: "tool.call" as const,
                turnId: turn.snapshot.turnId,
                callId: call.callId,
                tool: call.tool,
                arguments: call.arguments,
              };
              const result =
                strategy === "all"
                  ? await (
                      await f.plugin.dispatcher.turns.prepare(effect, backendContext)
                    ).dispatch()
                  : await turn.tool(effect, signal);
              const value = object(result)["result"];
              expect(object(value)["status"]).toBe(
                call.callId === "too-early" || call.callId.startsWith("stale-")
                  ? "refused"
                  : "completed",
              );
              if (call.callId.startsWith("stale-")) {
                const text = object(value)["text"];
                if (typeof text !== "string") throw new Error("missing tool result text");
                staleResults.push(object(JSON.parse(text))["status"]);
              }
              if (strategy === "all") {
                const message = { kind: "tool-result", callId: call.callId, result: value };
                if (!isTurnMessage(message)) throw new Error("invalid backend tool result");
                conversation.push(message);
              }
            }
          }
          expect(staleResults).toEqual(strategy === "all" ? ["denied", "denied"] : []);
        } finally {
          release();
        }
        return { status: "completed", output: { status: "completed", finalText: "done" } };
      });
    const bodies: string[] = [];
    let approvals = 0;
    try {
      await mcp.connect(admitted.execution.profileId, "peer", new AbortController().signal);
      const grants = createGrantService({
        store: f.journal.grants,
        workspaceId: "workspace",
        notify() {},
      });
      const tools = consentMcpTools(
        mcp.select(admitted.execution, mcp.references(admitted.execution.profileId)),
        { execution: admitted.execution, scope: admitted.admission.scope },
        grants.enforcement,
        async (target) => {
          approvals++;
          const offers = await grants.offers(target);
          await grants.decide(
            target.approvalId,
            target.target,
            {
              decision: "allow-once",
              offerId: offers.defaultOfferId,
              revision: offers.revision,
              expectedEpoch: offers.epoch,
              highRiskConfirmed: false,
            },
            () => true,
          );
          return true;
        },
        await grants.enforcement.capture(admitted.execution.profileId),
      );
      const hidden = tools.find((tool) => tool.entry.provenance.name === "lookup");
      if (!hidden) throw new Error("missing hidden tool");
      hiddenTarget.selectionId = hidden.alias;
      expect(
        await runPluginTurn({
          admitted,
          journal: f.journal,
          dispatcher: f.plugin.dispatcher,
          tools,
          provider: "messages",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
          maxOutputTokens: 32,
          maxModelRequests: strategy === "all" ? 4 : 3,
          fetcher: async (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("missing body");
            bodies.push(init.body);
            const call = calls(bodies.length)[0];
            return strategy === "all" && call?.kind === "tool-call"
              ? messageResponse({ id: call.callId, name: hidden.alias, input: {} })
              : messageResponse(false, strategy === "all" ? "done" : "answer");
          },
        }),
      ).toEqual({ status: "completed", text: "done" });
      const schemas = bodies.map((body) => {
        const declarations = object(JSON.parse(body))["tools"];
        if (!Array.isArray(declarations)) throw new Error("missing tool schemas");
        return declarations.map((tool) => object(tool)["name"]);
      });
      expect(schemas.map((names) => names.includes(hidden.alias))).toEqual(
        strategy === "all" ? [true, true, false, false] : [false, true, true],
      );
      expect(schemas.every((names) => names.includes("search_mcp_tools"))).toBe(strategy !== "all");
      expect(
        requests.map((request) => request.tools.some((tool) => tool.alias === hidden.alias)),
      ).toEqual(loop ? [] : strategy === "all" ? [true, true, false, false] : [false, true, true]);
      expect(
        loop ||
          bodies[strategy === "all" ? 2 : 1]?.includes(
            strategy === "all" ? "denied" : "Tool was not advertised in this request",
          ),
      ).toBe(true);
      expect(
        remote.messages.filter((message) => object(message)["method"] === "tools/call"),
      ).toHaveLength(1);
      expect(approvals).toBe(1);
    } finally {
      invoke.mockRestore();
      await mcp.close();
      await remote.close();
      await f.close();
    }
  },
);
