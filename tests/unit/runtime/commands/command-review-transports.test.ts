import { expect, it } from "vitest";
import {
  createCommandApprovalBoundary,
  type CommandUserApprovalRequest,
  type ExecuteAuthorizedCommand,
} from "../../../../packages/runtime/src/commands/command-approval.ts";
import {
  type ChatReviewerSelection,
  type CommandReviewBindings,
} from "../../../../packages/runtime/src/commands/command-review.ts";
import {
  COMMAND_REVIEW_OUTPUT_SCHEMA,
  COMMAND_REVIEW_POLICY,
} from "../../../../packages/runtime/src/commands/command-review-schema.ts";
import { createSupportedChatJudgeBackend } from "../../../../packages/runtime/src/commands/command-review-judge.ts";

const execution = {
  profileId: "profile-synthetic",
  runId: "run-synthetic",
  generation: "generation-synthetic",
  configRevision: "revision-synthetic",
};
const action = { executable: "cat", argv: ["notes.txt"], cwd: "/workspace", environment: {} };
const displayedAction = { ...action, environment: [] };
const reviewerKey = "synthetic-reviewer-key-not-for-context";
const codingKey = "synthetic-coding-key-never-selected";

interface NativeReviewBody {
  readonly model?: string;
  readonly stream?: boolean;
  readonly system?: string;
  readonly messages: readonly [{ readonly role: string; readonly content: string }];
  readonly output_config: { readonly format: { readonly type: string; readonly schema: unknown } };
  readonly systemInstruction: unknown;
  readonly contents: readonly [
    { readonly role: string; readonly parts: readonly [{ readonly text: string }] },
  ];
  readonly generationConfig: {
    readonly responseMimeType: string;
    readonly responseSchema: unknown;
  };
}

interface ReviewState {
  readonly provenance: {
    readonly bindings: CommandReviewBindings;
    readonly evidenceOnly: { readonly exactAction: { readonly value: typeof displayedAction } };
    readonly actualUserRequest: { readonly value: string };
    readonly trustedRuntimeAuthorization: { readonly authorizedScope: readonly string[] };
  };
}

function nativeResponse(provider: ChatReviewerSelection["providerReference"], text: string) {
  const events =
    provider === "anthropic-messages"
      ? [
          {
            type: "message_start",
            message: {
              id: "msg-review-synthetic",
              type: "message",
              role: "assistant",
              model: "reviewer-model-synthetic",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 8, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 16 },
          },
          { type: "message_stop" },
        ]
          .map((event) => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`)
          .join("")
      : `data: ${JSON.stringify({
          candidates: [
            { index: 0, content: { role: "model", parts: [{ text }] }, finishReason: "STOP" },
          ],
        })}\r\n\r\n`;
  return new Response(events, { headers: { "content-type": "text/event-stream" } });
}

it.each(["anthropic-messages", "google-generate-content"] as const)(
  "%s reviewer transport permits a bound read and sends invalid decisions to exact human approval",
  async (providerReference) => {
    const reviewer: ChatReviewerSelection = {
      backend: "chat-judge",
      providerReference,
      credentialReference: "reviewer-credential-synthetic",
      modelReference: "reviewer-model-synthetic",
    };
    const selections: ChatReviewerSelection[] = [];
    const approvals: CommandUserApprovalRequest[] = [];
    const effects: ExecuteAuthorizedCommand[] = [];
    const sentBindings: CommandReviewBindings[] = [];
    const credentials = new Map([
      [
        reviewer.credentialReference,
        { accountId: "reviewer-account-synthetic", apiKey: reviewerKey },
      ],
      ["coding-credential-synthetic", { accountId: "coding-account-synthetic", apiKey: codingKey }],
    ]);
    let reply: "allow" | "malformed" | "mismatch" = "allow";
    const expectedWire = {
      "anthropic-messages": {
        url: "https://api.anthropic.com/v1/messages",
        messagesKey: reviewerKey,
        generateContentKey: null,
        model: reviewer.modelReference,
        hasModel: true,
        stream: true,
        system: COMMAND_REVIEW_POLICY,
        partsCount: undefined,
        format: { type: "json_schema", schema: COMMAND_REVIEW_OUTPUT_SCHEMA },
        schema: COMMAND_REVIEW_OUTPUT_SCHEMA,
      },
      "google-generate-content": {
        url: "https://generativelanguage.googleapis.com/v1beta/models/reviewer-model-synthetic:streamGenerateContent?alt=sse",
        messagesKey: null,
        generateContentKey: reviewerKey,
        model: undefined,
        hasModel: false,
        stream: undefined,
        system: { parts: [{ text: COMMAND_REVIEW_POLICY }] },
        partsCount: 1,
        format: "application/json",
        schema: {
          type: "OBJECT",
          required: COMMAND_REVIEW_OUTPUT_SCHEMA.required,
          properties: { bindings: { type: "OBJECT" }, decision: { type: "STRING" } },
        },
      },
    }[providerReference];
    const transportFailures: unknown[] = [];
    const chat = createSupportedChatJudgeBackend({
      resolveCredential: async (selection) => {
        selections.push(selection);
        return credentials.get(selection.credentialReference);
      },
      fetcher: async (url, init) => {
        try {
          expect(init?.method).toBe("POST");
          expect(init?.signal).toBeInstanceOf(AbortSignal);
          if (typeof init?.body !== "string") throw new TypeError("review body must be text");
          expect(init.body).not.toContain(reviewerKey);
          expect(init.body).not.toContain(codingKey);
          const body = JSON.parse(init.body) as NativeReviewBody;
          expect(body).not.toHaveProperty("tools");
          const headers = new Headers(init.headers);
          expect(headers.get("authorization")).toBeNull();
          let stateText: string;
          let system: unknown;
          let userCount: number;
          let userRole: string;
          let partsCount: number | undefined;
          let format: unknown;
          let schema: unknown;
          if (providerReference === "anthropic-messages") {
            system = body.system;
            userCount = body.messages.length;
            userRole = body.messages[0].role;
            partsCount = undefined;
            format = body.output_config.format;
            schema = body.output_config.format.schema;
            stateText = body.messages[0].content;
          } else {
            system = body.systemInstruction;
            userCount = body.contents.length;
            userRole = body.contents[0].role;
            partsCount = body.contents[0].parts.length;
            format = body.generationConfig.responseMimeType;
            schema = body.generationConfig.responseSchema;
            stateText = body.contents[0].parts[0].text;
          }
          expect(url).toBe(expectedWire.url);
          expect(headers.get("x-api-key")).toBe(expectedWire.messagesKey);
          expect(headers.get("x-goog-api-key")).toBe(expectedWire.generateContentKey);
          expect(body.model).toBe(expectedWire.model);
          expect(Object.hasOwn(body, "model")).toBe(expectedWire.hasModel);
          expect(body.stream).toBe(expectedWire.stream);
          expect(system).toEqual(expectedWire.system);
          expect(userCount).toBe(1);
          expect(userRole).toBe("user");
          expect(partsCount).toBe(expectedWire.partsCount);
          expect(format).toEqual(expectedWire.format);
          expect(schema).toMatchObject(expectedWire.schema);
          const state = JSON.parse(stateText) as ReviewState;
          expect(state.provenance.evidenceOnly.exactAction.value).toEqual(displayedAction);
          expect(state.provenance.actualUserRequest.value).toBe("Read notes.txt.");
          expect(state.provenance.trustedRuntimeAuthorization.authorizedScope).toEqual([
            "read notes.txt",
          ]);
          expect(stateText).not.toContain(reviewerKey);
          expect(stateText).not.toContain(codingKey);
          const bindings: CommandReviewBindings = state.provenance.bindings;
          sentBindings.push(bindings);
          return nativeResponse(
            providerReference,
            reply === "malformed"
              ? "not JSON"
              : JSON.stringify({
                  bindings:
                    reply === "mismatch" ? { ...bindings, action: "another-action" } : bindings,
                  risk: "low",
                  authorization: "within-scope",
                  decision: "allow",
                  rationale: "The requested read is within the current scope.",
                }),
          );
        } catch (error) {
          transportFailures.push(error);
          throw error;
        }
      },
    });
    const boundary = createCommandApprovalBoundary({
      resolveSettings: () => ({
        revision: execution.configRevision,
        mode: "auto-approve",
        reviewer,
        criteria: { maximumRisk: "low" },
      }),
      currentAuthorization: () => ({
        status: "allowed",
        userApprovalRequired: false,
        authorizedScope: ["read notes.txt"],
        evidence: [{ label: "User grant", value: "Read notes.txt." }],
      }),
      readReviewContext: () => ({
        userRequest: "Read notes.txt.",
        taskObjective: "Read the requested file.",
        priorHistory: [],
        localEvidence: [],
        agentRationale: "Inspect the requested notes.",
      }),
      reviewBackends: { chat },
      requestUserApproval: async (request) => {
        approvals.push(request);
        return { status: "denied", binding: request.bindings.decision };
      },
      executeAuthorized: async (effect) => {
        effects.push(effect);
        return "read-recorded";
      },
    });

    const permitted = await boundary.execute({ callId: "native-permitted", execution, action });
    if (transportFailures.length) throw transportFailures[0];
    expect(permitted).toMatchObject({
      status: "executed",
      result: "read-recorded",
      decision: { source: "review", mode: "auto-approve", binding: sentBindings[0]?.decision },
    });
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ execution, action, callId: "native-permitted" });
    expect(approvals).toHaveLength(0);

    for (const invalid of ["malformed", "mismatch"] as const) {
      reply = invalid;
      const callId = `native-${invalid}`;
      const result = await boundary.execute({ callId, execution, action });
      if (transportFailures.length) throw transportFailures[0];
      expect(result).toEqual({ status: "denied", reason: "user-denied" });
      expect(approvals.at(-1)).toMatchObject({
        callId,
        execution,
        action: displayedAction,
        reason: "review-malformed",
        bindings: sentBindings.at(-1),
      });
      expect(JSON.stringify(result)).not.toContain(reviewerKey);
      expect(effects).toHaveLength(1);
    }
    expect(approvals).toHaveLength(2);
    expect(sentBindings).toHaveLength(3);
    expect(selections).toEqual([reviewer, reviewer, reviewer]);
    expect(JSON.stringify(permitted)).not.toContain(reviewerKey);
    expect(JSON.stringify(approvals)).not.toContain(reviewerKey);
  },
);
