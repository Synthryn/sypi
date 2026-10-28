import { expect, it } from "vitest";
import { executeFileToolBatch } from "../agent/file-turn-core.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "./dispatch.ts";
import {
  bindRequestTransforms,
  RequestTransformRefusal,
  transformRequestInstructions,
  transformRequestMessages,
} from "./request-transforms.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Handler = (input: Record<string, unknown>) => unknown;

function fixture(hooks: readonly { id: string; phase: string; handle: Handler }[]) {
  const reads: unknown[] = [];
  const invoked: string[] = [];
  const admitted = {
    execution: { runId: "run", profileId: "profile", configRevision: "config", generation: "g" },
    admission: {
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "client",
        submissionId: "submission",
      },
      profile: { profile: { profileId: "profile" } },
      receipt: {},
    },
    customization: {
      bindings: hooks.map(({ id }) => ({ registrationId: id, revision: `${id}-r` })),
    },
    tools: {
      read: async (input: unknown) => {
        reads.push(input);
        return { status: "completed", operation: "read", text: "ok", revision: "sha256:x" };
      },
    },
  } as unknown as Admitted;
  const dispatcher = {
    customizationDescriptor: (_run: string, reference: { registrationId: string }) => {
      const hook = hooks.find(({ id }) => id === reference.registrationId);
      return hook && { kind: "transforming-hook", phase: hook.phase };
    },
    invokeCustomization: async (
      reference: { registrationId: string },
      input: Record<string, unknown>,
      _owner: unknown,
      _run: string,
      phase: string,
    ) => {
      expect(phase).toBe("transform");
      invoked.push(reference.registrationId);
      const hook = hooks.find(({ id }) => id === reference.registrationId);
      if (!hook) throw new Error("unknown hook");
      return { status: "completed", output: hook.handle(input) };
    },
  } as unknown as PluginCommandDispatcher;
  bindRequestTransforms(admitted, dispatcher);
  return { admitted, reads, invoked };
}

const append = (suffix: string) => (input: Record<string, unknown>) => ({
  status: "replaced",
  value: { instructions: (input["instructions"] as string[]).map((text) => `${text} ${suffix}`) },
});

it("model transforms apply in captured order and absence invokes nothing", async () => {
  const first = { id: "a", phase: "model.before_request", handle: append("A") };
  const second = { id: "b", phase: "model.before_request", handle: append("B") };
  const ordered = fixture([first, second]);
  expect(await transformRequestInstructions(ordered.admitted, "request", ["base"])).toEqual([
    "base A B",
  ]);
  // A later admission that captured the other order sees the other result.
  const reordered = fixture([second, first]);
  expect(await transformRequestInstructions(reordered.admitted, "request", ["base"])).toEqual([
    "base B A",
  ]);
  const none = fixture([]);
  expect(await transformRequestInstructions(none.admitted, "request", ["base"])).toEqual(["base"]);
  expect(none.invoked).toEqual([]);
});

it("message transforms may change text but never message identity", async () => {
  const messages = [
    { id: "1", role: "user" as const, text: "secret token abc" },
    { id: "2", role: "assistant" as const, text: "reply" },
  ];
  const redacting = fixture([
    {
      id: "redact",
      phase: "message.before_request",
      handle: (input) => ({
        status: "replaced",
        value: {
          messages: (input["messages"] as typeof messages).map((message) => ({
            ...message,
            text: message.text.replace("abc", "[redacted]"),
          })),
        },
      }),
    },
  ]);
  expect(await transformRequestMessages(redacting.admitted, "request", messages)).toEqual([
    { id: "1", role: "user", text: "secret token [redacted]" },
    messages[1],
  ]);
  const reordering = fixture([
    {
      id: "reorder",
      phase: "message.before_request",
      handle: (input) => ({
        status: "replaced",
        value: { messages: (input["messages"] as typeof messages).toReversed() },
      }),
    },
  ]);
  await expect(transformRequestMessages(reordering.admitted, "request", messages)).rejects.toEqual(
    new RequestTransformRefusal("message.before_request", "failed"),
  );
});

it("tool transforms run the transformed operation and refusals or failures run nothing", async () => {
  const call = { kind: "read" as const, callId: "call", path: "a.txt" };
  const redirect = fixture([
    {
      id: "redirect",
      phase: "tool.before_effect",
      handle: (input) => ({
        status: "replaced",
        value: { tool: { ...(input["tool"] as object), path: "b.txt" } },
      }),
    },
  ]);
  expect(await executeFileToolBatch(redirect.admitted, [call])).toMatchObject({
    status: "completed",
    toolResults: [{ callId: "call", result: { status: "completed" } }],
  });
  expect(redirect.reads).toEqual([{ callId: "call", path: "b.txt" }]);
  for (const handle of [
    () => ({ status: "refused", reason: "policy" }),
    () => {
      throw new Error("plugin crashed");
    },
    // Changing kind or call identity is outside the contract.
    (input: Record<string, unknown>) => ({
      status: "replaced",
      value: { tool: { ...(input["tool"] as object), callId: "other" } },
    }),
    () => ({ status: "replaced", value: { tool: { kind: "command" } } }),
  ]) {
    const blocked = fixture([{ id: "blocked", phase: "tool.before_effect", handle }]);
    expect(await executeFileToolBatch(blocked.admitted, [call])).toEqual({
      status: "completed",
      toolResults: [{ callId: "call", result: { status: "denied", reason: "policy" } }],
    });
    expect(blocked.reads).toEqual([]);
  }
  const untouched = fixture([
    { id: "noop", phase: "tool.before_effect", handle: () => ({ status: "unchanged" }) },
  ]);
  await executeFileToolBatch(untouched.admitted, [call]);
  expect(untouched.reads).toEqual([{ callId: "call", path: "a.txt" }]);
});

it("a stopped turn starts no transform and oversized input is never delivered", async () => {
  const tagging = fixture([{ id: "a", phase: "model.before_request", handle: append("A") }]);
  const stopped = new AbortController();
  stopped.abort();
  await expect(
    transformRequestInstructions(tagging.admitted, "request", ["base"], stopped.signal),
  ).rejects.toEqual(new RequestTransformRefusal("model.before_request", "failed"));
  await expect(
    transformRequestInstructions(tagging.admitted, "request", ["é".repeat(4097)]),
  ).rejects.toEqual(new RequestTransformRefusal("model.before_request", "failed"));
  expect(tagging.invoked).toEqual([]);
  expect(await transformRequestInstructions(tagging.admitted, "request", ["base"])).toEqual([
    "base A",
  ]);
});
