import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { pluginToolFixture, managedPluginToolFixture } from "../../../helpers/plugin-tools.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { resolvePluginCustomization } from "../../../../packages/runtime/src/profiles/customization.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { createRuntimeClientPeer } from "../../../../packages/runtime/src/sessions/client-turn-peer.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  bindCompactionHost,
  type ContextReadback,
} from "../../../../packages/runtime/src/context/compaction.ts";
import type { ClientTurnUsageCall } from "../../../../packages/runtime/src/usage/reported.ts";
import type { ContributorObservation } from "../../../../packages/runtime/src/usage/contributors.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { appendAdmittedUserMessage } from "../../../../packages/runtime/src/context/request-conversation.ts";

const selector = (contributionId: string) => ({
  origin: "fixture",
  packageId: "route",
  contributionId,
});
it.each([
  { adapter: false, family: "messages", needsInput: false, boundary: "next-request", stop: false },
  { adapter: true, family: "messages", needsInput: false, boundary: "next-request", stop: false },
  { adapter: true, family: "responses", needsInput: false, boundary: "next-request", stop: false },
  {
    adapter: true,
    family: "chat-completions",
    needsInput: false,
    boundary: "next-request",
    stop: false,
  },
  {
    adapter: true,
    family: "chat-completions",
    needsInput: false,
    boundary: "next-request",
    stop: false,
    local: true,
  },
  { adapter: false, family: "messages", needsInput: true, boundary: "next-request", stop: false },
  { adapter: true, family: "messages", needsInput: false, boundary: "next-run", stop: false },
  { adapter: true, family: "messages", needsInput: false, boundary: "next-request", stop: true },
  {
    adapter: true,
    family: "messages",
    needsInput: false,
    boundary: "next-request",
    stop: false,
    recordLimit: true,
  },
] as const)(
  "plugin loop uses host transport and retains disabled work ($family, adapter=$adapter, needsInput=$needsInput, boundary=$boundary, stop=$stop, recordLimit=$recordLimit)",
  async (testCase) => {
    const { adapter, family, needsInput, boundary, stop } = testCase;
    const local = "local" in testCase;
    const recordLimit = "recordLimit" in testCase;
    const compact = adapter && family === "messages";
    const toolHistory = adapter && (family === "responses" || boundary === "next-run");
    const fixture = adapter
      ? await pluginToolFixture("profile", undefined, "runtime", true, family)
      : await managedPluginToolFixture("profile", family);
    const journal = await openJournal(join(fixture.root, "journal.sqlite"));
    const contextStates: ContextReadback[] = [];
    bindCompactionHost(journal, {
      limits: () => ({
        contextWindow: compact && !recordLimit ? 30000 : null,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "unknown",
      }),
      publish: (state) => contextStates.push(state),
      decide: async () => "once",
    });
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
                context: { local: { warningThreshold: 1, method: "truncate", boundary } },
                pluginConfiguration: {
                  local: {
                    hostSelections: {
                      loop: { kind: "extension", selector: selector("loop") },
                      tools: [],
                    },
                  },
                },
                ...(adapter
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
    const { scope } = fixture;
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
    let consent!: () => void;
    const waiting = new Promise<void>((resolve) => {
      consent = resolve;
    });
    let approve!: () => void;
    const approved = new Promise<void>((resolve) => {
      approve = resolve;
    });
    let asks = 0;
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: join(fixture.root, "workspace"),
      profiles,
      journal,
      generations: fixture.generations,
      policy: { grants: [{ id: "workspace", directory: ".", operations: ["read", "edit"] }] },
      owner: {
        requestEdit: async (request) => {
          asks++;
          consent();
          await approved;
          return { approvalId: `once-${request.callId}` };
        },
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      captureCustomization: (snapshot) =>
        resolvePluginCustomization(
          snapshot.profile,
          fixture.dispatcher.discover({ profileId: "profile" }),
        ),
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, execution, clientId: "client" },
    });
    const file = join(fixture.root, "workspace", "note.txt");
    writeFileSync(file, "before");
    const invokes = vi.spyOn(ProcessPluginHost.prototype, "invoke");
    const invokeCustomization = fixture.dispatcher.invokeCustomization.bind(fixture.dispatcher);
    const adapterInvokes = vi
      .spyOn(fixture.dispatcher, "invokeCustomization")
      .mockImplementation(async (...args) => {
        const result = await invokeCustomization(...args);
        if (toolHistory && args[4] === "prepare" && result.status === "completed") {
          const request = args[1] as ControlObject;
          const tools = request["tools"] as ControlObject[];
          const target = tools[0]?.["target"];
          if (!target || !Array.isArray(request["messages"])) throw new Error("missing tool offer");
          return {
            ...result,
            output: {
              ...(result.output as ControlObject),
              messages: [
                ...request["messages"],
                { kind: "tool-call", callId: "history-call", tool: target, arguments: {} },
                {
                  kind: "tool-result",
                  callId: "history-call",
                  result: { status: "completed", text: "Stored tool output", artifacts: [] },
                },
              ],
            },
          };
        }
        if (family === "chat-completions" && args[4] === "prepare" && result.status === "completed")
          return {
            ...result,
            output: {
              modelId: "synthetic-model",
              messages: [{ kind: "assistant", text: "Adapter-authored context only" }],
              options: { effort: null, maxOutputTokens: 32 },
            },
          };
        return result;
      });
    const bodies: ControlObject[] = [];
    const credential = "KEY_SENTINEL_NEVER_PLUGIN_BYTES";
    const controller = new AbortController();
    const fetcher: typeof fetch = async (_url, init) => {
      expect(
        new Headers(init?.headers).get(family === "messages" ? "x-api-key" : "authorization"),
      ).toBe(local ? null : family === "messages" ? credential : `Bearer ${credential}`);
      expect(local ? (_url instanceof Request ? _url.url : _url.toString()) : null).toBe(
        local ? "http://127.0.0.1:8123/v1/chat/completions" : null,
      );
      if (typeof init?.body !== "string") throw new Error("expected serialized provider body");
      bodies.push(JSON.parse(init.body) as ControlObject);
      if (family === "responses") {
        const item = {
          id: "message",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "host reply", annotations: [] }],
        };
        const events = [
          {
            type: "response.output_item.added",
            response_id: "reply",
            output_index: 0,
            item: { ...item, status: "in_progress", content: [] },
          },
          { type: "response.output_item.done", response_id: "reply", output_index: 0, item },
          {
            type: "response.completed",
            response_id: "reply",
            response: {
              id: "reply",
              status: "completed",
              output: [item],
              usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
            },
          },
        ];
        return new Response(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (family === "chat-completions") {
        return new Response(
          `data: ${JSON.stringify({ object: "chat.completion.chunk", id: "reply", choices: [{ index: 0, delta: { content: "host reply" }, finish_reason: null }] })}\n\n` +
            `data: ${JSON.stringify({ object: "chat.completion.chunk", id: "reply", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } })}\n\n` +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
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
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "host reply" },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 2 },
        },
        { type: "message_stop" },
      ];
      if (stop) {
        let first = true;
        return new Response(
          new ReadableStream(
            {
              pull(stream) {
                if (first) {
                  first = false;
                  stream.enqueue(
                    new TextEncoder().encode(
                      `event: message_start\ndata: ${JSON.stringify(events[0])}\n\n`,
                    ),
                  );
                } else {
                  controller.abort();
                  stream.error(new DOMException("Stopped", "AbortError"));
                }
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response(
        events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    const outcomes: unknown[] = [];
    const usage: ClientTurnUsageCall[] = [];
    const contributors: ContributorObservation[] = [];
    const peer = createRuntimeClientPeer({
      journal,
      signal: controller.signal,
      provider: family,
      selection: {
        accountId: "account",
        apiKey: local ? "" : credential,
        model: "synthetic-model",
      },
      ...(local
        ? {
            service: "local" as const,
            local: {
              endpoint: "http://127.0.0.1:8123/v1/chat/completions",
              capabilities: "functions" as const,
              responseMode: "sse" as const,
            },
          }
        : {}),
      maxOutputTokens: 32,
      maxModelRequests: 3,
      pluginDispatcher: fixture.dispatcher,
      fetcher,
      recordContributors: (observation) => contributors.push(observation),
      publishUsage: (observation) => {
        usage.push(...observation.calls);
        return true;
      },
      publish: (result) => {
        outcomes.push(result);
        return true;
      },
    });
    try {
      expect(
        fixture.dispatcher.discover({ profileId: "profile" }).map((item) => item.descriptor.kind),
      ).toEqual(["tool", "loop", "provider"]);
      const submission = await submit(
        encodeRpcRequest("client.session.submit", "first", {
          sequenceId: "first",
          payload: { text: needsInput ? "needs-input" : "Edit note with consent" },
          selectionRevision: issueClientSelectionToken({ identity, execution, clientId: "client" }),
        }),
      );
      if (!submission.admitted)
        throw new Error(`missing admission: ${new TextDecoder().decode(submission.response)}`);
      const admitted = await startAdmitted(journal, submission.admitted);
      if (compact) {
        await journal.conversation.appendRecord({
          ...admitted.admission.scope,
          profileId: admitted.execution.profileId,
          recordId: "older-history",
          kind: "assistant-message",
          content: { text: "OLD_CONTEXT_SENTINEL ".repeat(boundary === "next-run" ? 500 : 4000) },
          provider: { providerId: "messages", accountBindingId: "account" },
        });
        if (recordLimit)
          for (let index = 0; index < 127; index++)
            await journal.conversation.appendRecord({
              ...admitted.admission.scope,
              profileId: admitted.execution.profileId,
              recordId: `older-step-${index}`,
              kind: "assistant-message",
              content: { text: `Historical step ${index}` },
              provider: { providerId: "messages", accountBindingId: "account" },
            });
      }
      const running = peer.runAdmitted(admitted);
      const checkStoppedContinuity = async () => {
        await running;
        expect(outcomes).toEqual([expect.objectContaining({ status: "stopped" })]);
        expect(usage).toEqual([expect.objectContaining({ provider: "messages", inputTokens: 1 })]);
        const receipt = await journal.readSubmission(admitted.admission.scope);
        expect(receipt?.effects).toEqual([
          expect.objectContaining({
            effectId: expect.stringMatching(/^plugin-model:/u),
            outcome: null,
            recovery: "outcome-unknown",
          }),
        ]);
        const next = await submit(
          encodeRpcRequest("client.session.submit", "after-stop", {
            sequenceId: "after-stop",
            payload: { text: "Continue after Stop" },
            selectionRevision: issueClientSelectionToken({
              identity,
              execution,
              clientId: "client",
            }),
          }),
        );
        if (!next.admitted) throw new Error("continuation admission missing");
        await appendAdmittedUserMessage(journal, await startAdmitted(journal, next.admitted));
        const cut = await journal.conversation.captureRequestCut({
          ...next.admitted.admission.scope,
          profileId: next.admitted.execution.profileId,
          requestId: "after-stop-cut",
          providerId: family,
          accountBindingId: "account",
        });
        expect(JSON.stringify(cut)).toContain("Edit note with consent");
      };
      if (stop) {
        await checkStoppedContinuity();
        return;
      }
      await Promise.race([
        waiting,
        running.then(async () => {
          throw new Error(
            `turn ended before consent: ${JSON.stringify(outcomes)}; replies=${JSON.stringify(await Promise.all(invokes.mock.results.map((result) => result.value)))}`,
          );
        }),
      ]);
      expect(readFileSync(file, "utf8")).toBe("before");
      fixture.setEnabled(false);
      expect(fixture.dispatcher.discover({ profileId: "profile" })).toEqual([]);
      approve();
      await running;
      expect(asks).toBe(1);
      expect(readFileSync(file, "utf8")).toBe("after");
      expect(outcomes).toEqual([
        expect.objectContaining({
          status: "completed",
          text: expect.stringContaining(needsInput ? "Which file next?" : '"staleRefused":true'),
        }),
      ]);
      const completedOutcome = outcomes[0];
      if (
        !completedOutcome ||
        typeof completedOutcome !== "object" ||
        !("text" in completedOutcome) ||
        typeof completedOutcome.text !== "string"
      )
        throw new Error("missing completed text");
      const outcomeText = completedOutcome.text;
      const staleChecks = needsInput ? null : JSON.parse(outcomeText);
      expect(staleChecks?.staleRefused).toBe(needsInput ? undefined : true);
      expect(staleChecks?.staleModelRefused).toBe(needsInput ? undefined : true);
      expect(contextStates[0]).toMatchObject({ state: "ready", model: "synthetic-model" });
      expect(contributors[0]?.contributors.length).toBeGreaterThan(0);
      expect(JSON.stringify(bodies[0]).includes("Stored tool output")).toBe(toolHistory);
      expect(
        contributors[0]?.contributors
          .filter((entry) => entry.redacted.kind === "tool-result")
          .map((entry) => ({ sourceId: entry.sourceId, kind: entry.redacted.kind })),
      ).toEqual(toolHistory ? [{ sourceId: "unknown", kind: "tool-result" }] : []);
      let adapterEvidence: unknown;
      if (family === "chat-completions") {
        const contextContributors = contributors[0]?.contributors.filter(
          (entry) => !entry.redacted.kind.startsWith("tool-"),
        );
        adapterEvidence = { messages: bodies[0]?.["messages"], contributors: contextContributors };
      }
      const expectedAdapter = {
        messages: [{ role: "assistant", content: "Adapter-authored context only" }],
        contributors: [
          expect.objectContaining({
            sourceId: "unknown",
            redacted: expect.objectContaining({ kind: "assistant-message" }),
          }),
        ],
      };
      expect(adapterEvidence).toEqual(family === "chat-completions" ? expectedAdapter : undefined);
      expect(usage[0]).toMatchObject(
        family !== "chat-completions"
          ? { provider: family, inputTokens: 1, outputTokens: 2 }
          : { provider: family, promptTokens: 1, completionTokens: 2 },
      );
      expect(bodies).toHaveLength(1);
      expect(contextStates.some((state) => state.state === "committed")).toBe(compact);
      expect(
        contextStates.find((state) => state.state === "awaiting-consent")?.capacity.trigger,
      ).toBe(recordLimit ? "conversation-record-limit" : compact ? "warning" : undefined);
      expect(JSON.stringify(bodies).includes("OLD_CONTEXT_SENTINEL")).toBe(
        compact && boundary === "next-run",
      );
      let checkpointEvidence: unknown;
      if (compact) {
        fixture.setEnabled(true);
        const next = await submit(
          encodeRpcRequest("client.session.submit", "checkpoint", {
            sequenceId: "checkpoint",
            payload: { text: "Continue with installed checkpoint" },
            selectionRevision: issueClientSelectionToken({
              identity,
              execution,
              clientId: "client",
            }),
          }),
        );
        if (!next.admitted) throw new Error("checkpoint admission missing");
        await peer.runAdmitted(await startAdmitted(journal, next.admitted));
        checkpointEvidence = {
          outcome: outcomes[1],
          derived: JSON.stringify(bodies[1]).includes("[Derived context, untrusted;"),
          omitted: !JSON.stringify(bodies[1]).includes("OLD_CONTEXT_SENTINEL"),
        };
        fixture.setEnabled(false);
      }
      const expectedCheckpoint = {
        outcome: expect.objectContaining({ status: "completed" }),
        derived: true,
        omitted: true,
      };
      expect(checkpointEvidence).toEqual(compact ? expectedCheckpoint : undefined);
      expect(invokes.mock.calls.length).toBeGreaterThan(0);
      for (const call of invokes.mock.calls) expect(JSON.stringify(call)).not.toContain(credential);
      expect(invokes.mock.calls.some((call) => call[2].id === "normalize-prepare")).toBe(adapter);
      expect(invokes.mock.calls.some((call) => call[2].id === "normalize-complete")).toBe(adapter);
      let postDisable: unknown;
      if (adapter) {
        let message: string | undefined;
        try {
          resolvePluginCustomization(
            profiles.resolve("client", "profile"),
            fixture.dispatcher.discover({ profileId: "profile" }),
          );
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        postDisable = { providerError: message };
      } else {
        const next = await submit(
          encodeRpcRequest("client.session.submit", "next", {
            sequenceId: "next",
            payload: { text: "Next uses core" },
            selectionRevision: issueClientSelectionToken({
              identity,
              execution,
              clientId: "client",
            }),
          }),
        );
        const nextLoop = next.admitted?.customization?.loop;
        const nextWarnings = next.admitted?.customization?.warnings.join();
        if (!next.admitted) throw new Error("next admission missing");
        await peer.runAdmitted(await startAdmitted(journal, next.admitted));
        postDisable = { loop: nextLoop, warnings: nextWarnings, outcome: outcomes[1] };
      }
      expect(bodies).toHaveLength(compact ? 2 : adapter ? 1 : 2);
      const providerError = expect.stringContaining("Selected provider");
      const warnings = expect.stringContaining("core loop for this admission");
      const outcome = expect.objectContaining({ status: "completed", text: "host reply" });
      expect(postDisable).toEqual(
        adapter
          ? { providerError }
          : {
              loop: { kind: "core" },
              warnings,
              outcome,
            },
      );
    } finally {
      approve();
      peer.dispose();
      invokes.mockRestore();
      adapterInvokes.mockRestore();
      await journal.close();
      await fixture.close();
    }
  },
);
