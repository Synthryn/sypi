import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  openEffortSupport,
  rememberingEffort,
  unsupportedEffort,
} from "../../../../../packages/runtime/src/providers/_shared/effort-support.ts";

const openAiChat = JSON.stringify({
  error: {
    message: "Invalid value: 'xhigh'. Supported values are: 'none', 'low', 'medium', and 'high'.",
    type: "invalid_request_error",
    param: "reasoning_effort",
    code: "invalid_value",
  },
});
const openAiResponses = JSON.stringify({
  error: {
    message:
      "Unsupported value: 'reasoning.effort' does not support 'minimal' with this model. Supported values are: 'low', 'medium', and 'high'.",
    param: "reasoning.effort",
    code: "unsupported_value",
  },
});
const anthropic = JSON.stringify({
  type: "error",
  error: {
    type: "invalid_request_error",
    message: "output_config.effort: Input should be 'low', 'medium', 'high' or 'max'",
  },
});
const compatible = JSON.stringify({
  error: { message: "reasoning_effort must be one of low, medium, high", code: 400 },
});
const unnamed = JSON.stringify({
  error: { message: "Unsupported value: xhigh for reasoning_effort" },
});

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const file = () => {
  const root = mkdtempSync(join(tmpdir(), "effort-support-"));
  temporaryRoots.push(root);
  return join(root, "state", "e.json");
};
const replying = (...replies: Response[]) => {
  const bodies: string[] = [];
  const send: typeof fetch = (_input, init) => {
    bodies.push(init?.body as string);
    return Promise.resolve(replies.shift() ?? new Response("{}"));
  };
  return { send, bodies };
};
const refusal = (body: string) => new Response(body, { status: 400 });

describe("unsupportedEffort", () => {
  it.each([
    ["OpenAI chat", openAiChat, ["none", "low", "medium", "high"]],
    ["OpenAI responses", openAiResponses, ["low", "medium", "high"]],
    ["Anthropic", anthropic, ["low", "medium", "high", "max"]],
    ["OpenAI-compatible host", compatible, ["low", "medium", "high"]],
    ["a host that names none", unnamed, []],
  ])("reads %s", (_name, body, allowed) => {
    expect(unsupportedEffort(400, body)?.allowed).toEqual(allowed);
  });

  it("ignores other refusals and statuses", () => {
    expect(
      unsupportedEffort(400, '{"error":{"message":"max_tokens is too large"}}'),
    ).toBeUndefined();
    expect(unsupportedEffort(429, openAiChat)).toBeUndefined();
  });
});

describe("EffortSupport", () => {
  it("sends what is not known to be refused as it is", () => {
    const support = openEffortSupport(file());
    expect(support.clamp("openai", "m", "xhigh")).toBe("xhigh");
  });

  it("clamps to the nearest named value, the lower on a tie", () => {
    const support = openEffortSupport(file());
    support.refuse("openai", "m", "xhigh", ["low", "high"]);
    expect(support.clamp("openai", "m", "xhigh")).toBe("high");
    expect(support.clamp("openai", "m", "medium")).toBe("low");
    expect(support.clamp("openai", "other", "xhigh")).toBe("xhigh");
  });

  it("steps down from a refused value when the host named none, and omits when nothing is left", () => {
    const support = openEffortSupport(file());
    support.refuse("p", "m", "xhigh", []);
    expect(support.clamp("p", "m", "xhigh")).toBe("high");
    support.refuse("p", "n", "low", []);
    support.refuse("p", "n", "minimal", []);
    for (const level of ["medium", "high", "xhigh", "max"]) support.refuse("p", "n", level, []);
    expect(support.clamp("p", "n", "high")).toBeUndefined();
  });

  it("survives a restart", () => {
    const path = file();
    openEffortSupport(path).refuse("openai", "m", "xhigh", ["low", "medium"]);
    expect(openEffortSupport(path).clamp("openai", "m", "xhigh")).toBe("medium");
  });
});

describe("rememberingEffort", () => {
  it("retries once with the nearest accepted value, then sends it first next time", async () => {
    const support = openEffortSupport(file());
    const { send, bodies } = replying(refusal(openAiChat), new Response("ok"), new Response("ok"));
    const call = rememberingEffort(send, support, "openai", "m");
    const request = JSON.stringify({ model: "m", reasoning_effort: "xhigh" });
    expect(await (await call("https://h/v1", { method: "POST", body: request })).text()).toBe("ok");
    await call("https://h/v1", { method: "POST", body: request });
    expect(bodies.map((body) => JSON.parse(body).reasoning_effort)).toEqual([
      "xhigh",
      "high",
      "high",
    ]);
  });

  it("clamps reasoning.effort and output_config.effort, and drops an emptied holder", async () => {
    const support = openEffortSupport(file());
    support.refuse("p", "m", "max", ["low"]);
    const { send, bodies } = replying();
    const call = rememberingEffort(send, support, "p", "m");
    const bare = rememberingEffort(send, support, "p", "n");
    await call("u", { body: JSON.stringify({ reasoning: { effort: "max", summary: "auto" } }) });
    await call("u", { body: JSON.stringify({ output_config: { effort: "max" }, stream: true }) });
    expect(JSON.parse(bodies[0] ?? "")).toEqual({ reasoning: { effort: "low", summary: "auto" } });
    expect(JSON.parse(bodies[1] ?? "")).toEqual({ output_config: { effort: "low" }, stream: true });

    for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"])
      support.refuse("p", "n", level, []);
    await bare("u", { body: JSON.stringify({ reasoning_effort: "max", stream: true }) });
    expect(JSON.parse(bodies[2] ?? "")).toEqual({ stream: true });
  });

  it("returns an unrelated failure untouched and does not retry it", async () => {
    const support = openEffortSupport(file());
    const { send, bodies } = replying(refusal('{"error":{"message":"bad tools"}}'));
    const reply = await rememberingEffort(
      send,
      support,
      "p",
      "m",
    )("u", {
      body: JSON.stringify({ reasoning_effort: "high" }),
    });
    expect(reply.status).toBe(400);
    expect(bodies).toHaveLength(1);
  });
});
