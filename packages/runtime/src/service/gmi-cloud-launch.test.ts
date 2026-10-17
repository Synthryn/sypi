import { expect, it } from "vitest";
import { createHeadlessProviderBindings } from "./provider-launch.ts";
import { requestChatCompletions } from "../providers/chat-completions.ts";

const args = [
  "--provider-kind",
  "chat-completions",
  "--provider-account",
  "gmi-launch-account",
  "--provider-model",
  "gmi-launch-model",
  "--provider-credential-reference",
  "gmi-credential",
  "--provider-model-reference",
  "gmi-model",
  "--provider-label",
  "GMI test",
  "--provider-key-env",
  "GMI_SELECTED_KEY",
  "--provider-options",
  '{"chat-completions":{"service":"gmi-cloud"}}',
];
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return "url" in input ? input.url : input.href;
}
function requestBody(requestValue: unknown): string {
  if (typeof requestValue !== "string") throw new Error("expected a string request body");
  return requestValue;
}
it("headless GMI configuration resolves only the selected key reference and connects the request", async () => {
  const key = "synthetic-launch-gmi-key";
  let sends = 0;
  const fetcher: typeof fetch = async (input, init) => {
    sends++;
    expect(requestUrl(input)).toBe("https://api.gmi-serving.com/v1/chat/completions");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${key}`);
    expect(JSON.parse(requestBody(init?.body))).toMatchObject({
      model: "gmi-launch-model",
      context_length_exceeded_behavior: "error",
    });
    return new Response(
      'data: {"id":"launch","object":"chat.completion.chunk","created":1800000000,"model":"gmi-launch-model","choices":[{"index":0,"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const { provider } = createHeadlessProviderBindings(
    args,
    { GMI_SELECTED_KEY: key, UNSELECTED_KEY: "not-selected" },
    fetcher,
  );
  if (!provider || provider.kind !== "chat-completions")
    throw new Error("missing configured Chat binding");
  expect(provider).toMatchObject({
    service: "gmi-cloud",
    credentialReference: "gmi-credential",
    modelReference: "gmi-model",
    selection: { accountId: "gmi-launch-account", apiKey: key, model: "gmi-launch-model" },
  });
  expect(sends).toBe(0);
  const result = await requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "Hello" }] } },
    provider.fetcher,
  );
  expect(result).toMatchObject({
    status: "completed",
    provider: "gmi-cloud-chat-completions",
    text: "Ready",
  });
  expect(sends).toBe(1);
  expect(args).not.toContain(key);
  expect(() => createHeadlessProviderBindings(args, { UNSELECTED_KEY: key }, fetcher)).toThrow(
    "selected provider API-key environment variable is missing or empty",
  );
  const missingReference = args.filter((_, index) => index !== 12 && index !== 13);
  expect(() =>
    createHeadlessProviderBindings(missingReference, { GMI_SELECTED_KEY: key }, fetcher),
  ).toThrow("--provider-key-env is required");
  expect(sends).toBe(1);
});
