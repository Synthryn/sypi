import { expect, it } from "vitest";
import { createHeadlessProviderBindings } from "./provider-launch.ts";
import { requestChatCompletions } from "../providers/chat-completions.ts";

const args = [
  "--provider-kind",
  "chat-completions",
  "--provider-account",
  "stepfun-launch-account",
  "--provider-model",
  "stepfun-launch-model",
  "--provider-credential-reference",
  "stepfun-credential",
  "--provider-model-reference",
  "stepfun-model",
  "--provider-label",
  "STEPFUN test",
  "--provider-key-env",
  "STEPFUN_SELECTED_KEY",
  "--provider-options",
  '{"chat-completions":{"service":"stepfun"}}',
];
it("StepFun CLI binding uses explicit selected credentials without startup discovery", async () => {
  const key = "synthetic-launch-stepfun-key";
  let sends = 0;
  const fetcher: typeof fetch = async (input, init) => {
    sends++;
    expect(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).toBe(
      "https://api.stepfun.ai/v1/chat/completions",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${key}`);
    expect(JSON.parse(init?.body as string)).toMatchObject({
      model: "stepfun-launch-model",
      stream: true,
    });
    return new Response(
      'data: {"id":"launch","object":"chat.completion.chunk","created":1800000000,"model":"stepfun-launch-model","choices":[{"index":0,"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const { provider } = createHeadlessProviderBindings(
    args,
    { STEPFUN_SELECTED_KEY: key, UNSELECTED_KEY: "not-selected" },
    fetcher,
  );
  if (!provider || provider.kind !== "chat-completions")
    throw new Error("missing configured Chat binding");
  expect(provider).toMatchObject({
    service: "stepfun",
    credentialReference: "stepfun-credential",
    modelReference: "stepfun-model",
    selection: { accountId: "stepfun-launch-account", apiKey: key, model: "stepfun-launch-model" },
  });
  expect(sends).toBe(0);
  const result = await requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "Hello" }] } },
    provider.fetcher,
  );
  expect(result).toMatchObject({
    status: "completed",
    provider: "stepfun-chat-completions",
    text: "Ready",
  });
  expect(sends).toBe(1);
  expect(args).not.toContain(key);
  expect(() => createHeadlessProviderBindings(args, { UNSELECTED_KEY: key }, fetcher)).toThrow(
    "selected provider API-key environment variable is missing or empty",
  );
  const missingReference = args.toSpliced(args.indexOf("--provider-model-reference"), 2);
  expect(() =>
    createHeadlessProviderBindings(missingReference, { STEPFUN_SELECTED_KEY: key }, fetcher),
  ).toThrow("--provider-model-reference is required");
  expect(sends).toBe(1);
});
