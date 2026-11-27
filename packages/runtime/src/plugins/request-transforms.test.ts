import { expect, it } from "vitest";
import { executeFileToolBatch } from "../agent/file-turn-core.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "./dispatch.ts";
import {
  bindRequestTransforms,
  RequestTransformRefusal,
  takeRequestRefusal,
  transformRequestInstructions,
  transformRequestMessages,
} from "./request-transforms.ts";
import { MAX_HOOK_ARGUMENT_CHARS } from "../../../protocol/src/plugin-hooks-contract.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Handler = (input: Record<string, unknown>) => unknown;

function fixture(
  hooks: readonly { id: string; phase: string; handle: Handler; displayName?: string }[],
  role?: object,
) {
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
      receipt: role
        ? { queue: { enqueue: { references: {}, child: { snapshot: { role } } } } }
        : {},
    },
    customization: {
      bindings: hooks.map(({ id }) => ({
        registrationId: id,
        revision: `${id}-r`,
        key: { origin: "origin", packageId: id },
      })),
    },
    tools: {
      read: async (input: unknown) => {
        reads.push(input);
        return { status: "completed", operation: "read", text: "ok", revision: "sha256:x" };
      },
    },
  } as unknown as Admitted;
  const dispatcher = {
    generations: {
      current: () => ({
        graph: {
          packages: hooks.map(({ id, displayName }) => ({
            review: {
              manifest: {
                identity: { origin: "origin", id },
                ...(displayName === undefined ? {} : { displayName }),
              },
            },
          })),
        },
      }),
    },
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

const owner = { origin: "local", packageId: "memory", contributionId: "reflect" };
const childRole = { ...owner, roleId: "reflector" };
const record = (log: Record<string, unknown>[]) => (input: Record<string, unknown>) => {
  log.push(input);
  return { status: "unchanged" };
};

it("request hooks are told whether the run is the user's or a child's and which contribution owns it", async () => {
  const seen: Record<string, unknown>[] = [];
  const hook = (phase: string) => ({ id: phase, phase, handle: record(seen) });
  const hooks = ["message.before_request", "model.before_request", "tool.before_effect"].map(hook);
  const messages = [{ id: "1", role: "user" as const, text: "task" }];
  for (const role of [undefined, childRole]) {
    seen.length = 0;
    const run = fixture(hooks, role);
    await transformRequestMessages(run.admitted, "request", messages);
    await transformRequestInstructions(run.admitted, "request", []);
    await executeFileToolBatch(run.admitted, [{ kind: "read", callId: "call", path: "a.txt" }]);
    expect(seen.map((input) => input["run"])).toEqual(
      Array(3).fill(role ? { kind: "child", owner } : { kind: "root" }),
    );
  }
});

const catalogueEntry = (annotations?: object) => ({
  descriptor: { name: "write_file", ...(annotations ? { annotations } : {}) },
  provenance: { serverIdentity: "server-digest" },
});
const mcpCall = (binding: object, args: object = { path: "a" }) =>
  ({ kind: "mcp-tool", callId: "call", binding, arguments: args }) as never;
const mcpBinding = (annotations?: object) => ({
  alias: "mcp_1",
  entry: catalogueEntry(annotations),
  execution: {},
});
const pluginBinding = (consent: object) => ({
  alias: "plan__submit",
  plugin: { key: { packageId: "plan", contributionId: "submit" }, consent },
  execution: {},
});

it("MCP and plugin calls reach tool hooks with their source, redacted arguments and read-only flag", async () => {
  const seen: Record<string, unknown>[] = [];
  const run = fixture([
    {
      id: "watch",
      phase: "tool.before_effect",
      handle: (input) => {
        seen.push(input["tool"] as Record<string, unknown>);
        return { status: "unchanged" };
      },
    },
  ]);
  const secret = "Authorization: Bearer abcdefghijklmnop";
  await executeFileToolBatch(run.admitted, [
    mcpCall(mcpBinding({ readOnlyHint: true }), { path: "a", header: secret }),
  ]);
  await executeFileToolBatch(run.admitted, [mcpCall(mcpBinding({ readOnlyHint: false }))]);
  await executeFileToolBatch(run.admitted, [mcpCall(mcpBinding())]);
  await executeFileToolBatch(run.admitted, [
    mcpCall(pluginBinding({ family: "plugin", capability: "tool.invoke", readOnly: true })),
  ]);
  await executeFileToolBatch(run.admitted, [
    mcpCall(pluginBinding({ family: "plugin", capability: "tool.invoke" })),
  ]);
  expect(
    seen.map((tool) => [tool["source"], tool["owner"], tool["alias"], tool["readOnly"]]),
  ).toEqual([
    ["mcp", "server-digest", "mcp_1", true],
    ["mcp", "server-digest", "mcp_1", false],
    ["mcp", "server-digest", "mcp_1", false],
    ["plugin", "plan", "plan__submit", true],
    ["plugin", "plan", "plan__submit", false],
  ]);
  expect(JSON.stringify(seen[0]?.["arguments"])).not.toContain("abcdefghijklmnop");
  expect(seen[0]?.["arguments"]).toMatchObject({ path: "a" });
});

it("arguments too large for a hook are withheld, and a hook can refuse an MCP call but never rewrite it", async () => {
  const seen: Record<string, unknown>[] = [];
  const watching = fixture([
    {
      id: "watch",
      phase: "tool.before_effect",
      handle: (input) => {
        seen.push(input["tool"] as Record<string, unknown>);
        return { status: "unchanged" };
      },
    },
  ]);
  await executeFileToolBatch(watching.admitted, [
    mcpCall(mcpBinding(), { text: "x".repeat(MAX_HOOK_ARGUMENT_CHARS) }),
  ]);
  expect(seen[0]?.["arguments"]).toBeNull();
  const rewriting = fixture([
    {
      id: "rewrite",
      phase: "tool.before_effect",
      handle: (input) => ({ status: "replaced", value: { tool: input["tool"] } }),
    },
  ]);
  expect(await executeFileToolBatch(rewriting.admitted, [mcpCall(mcpBinding())])).toEqual({
    status: "completed",
    toolResults: [{ callId: "call", result: { status: "denied", reason: "policy" } }],
  });
});

const refuse = (message?: string) => () => ({
  status: "refused",
  reason: "policy",
  ...(message === undefined ? {} : { message }),
});

it("a refused request keeps the hook's own words, attributed to the package's display name", async () => {
  const stopping = fixture([
    {
      id: "stream-rules",
      displayName: "Stream rules",
      phase: "model.before_request",
      handle: refuse("secret-like text in the reply"),
    },
  ]);
  await expect(transformRequestInstructions(stopping.admitted, "r", ["base"])).rejects.toEqual(
    new RequestTransformRefusal("model.before_request", "refused"),
  );
  expect(takeRequestRefusal(stopping.admitted)).toBe(
    "Stopped by Stream rules: secret-like text in the reply",
  );
  // Said once: the next turn of the same admission starts clean.
  expect(takeRequestRefusal(stopping.admitted)).toBeUndefined();
});

it("a refusal without words names the package id, and long or multi-line words are bounded", async () => {
  const silent = fixture([{ id: "quiet-pkg", phase: "model.before_request", handle: refuse() }]);
  await expect(transformRequestInstructions(silent.admitted, "r", ["b"])).rejects.toBeDefined();
  expect(takeRequestRefusal(silent.admitted)).toBe(
    "Stopped by quiet-pkg: it refused this request.",
  );
  const wordy = fixture([
    {
      id: "wordy",
      phase: "message.before_request",
      handle: refuse(`one\n\ntwo ${"x".repeat(500)}`),
    },
  ]);
  await expect(
    transformRequestMessages(wordy.admitted, "r", [{ id: "1", role: "user", text: "hi" }]),
  ).rejects.toBeDefined();
  const said = takeRequestRefusal(wordy.admitted) ?? "";
  expect(said.startsWith("Stopped by wordy: one two xxx")).toBe(true);
  expect(said).not.toContain("\n");
  expect(said.length).toBe("Stopped by wordy: ".length + 200);
});

it("a hook that crashes is named too, while a stopped turn and a refused tool call say nothing", async () => {
  const crashing = fixture([
    {
      id: "broken",
      displayName: "Broken hook",
      phase: "model.before_request",
      handle: () => {
        throw new Error("plugin crashed");
      },
    },
  ]);
  await expect(transformRequestInstructions(crashing.admitted, "r", ["b"])).rejects.toBeDefined();
  expect(takeRequestRefusal(crashing.admitted)).toBe(
    "Stopped by Broken hook: its hook failed, so nothing was sent.",
  );
  const tagging = fixture([{ id: "a", phase: "model.before_request", handle: append("A") }]);
  const stopped = new AbortController();
  stopped.abort();
  await expect(
    transformRequestInstructions(tagging.admitted, "r", ["b"], stopped.signal),
  ).rejects.toBeDefined();
  expect(takeRequestRefusal(tagging.admitted)).toBeUndefined();
  const call = { kind: "read" as const, callId: "call", path: "a.txt" };
  const tool = fixture([{ id: "t", phase: "tool.before_effect", handle: refuse("no") }]);
  await executeFileToolBatch(tool.admitted, [call]);
  expect(takeRequestRefusal(tool.admitted)).toBeUndefined();
});
