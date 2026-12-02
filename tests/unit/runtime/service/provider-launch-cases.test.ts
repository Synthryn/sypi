import { expect, it } from "vitest";
import { createHeadlessProviderBindings } from "../../../../packages/runtime/src/service/provider-launch.ts";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";

// Expectations are provider contracts, deliberately independent of the service registry.
const launches = [
  {
    name: "StepFun CLI binding uses explicit selected credentials without startup discovery",
    service: "stepfun",
    account: "stepfun-launch-account",
    model: "stepfun-launch-model",
    credentialReference: "stepfun-credential",
    modelReference: "stepfun-model",
    label: "STEPFUN test",
    keyVariable: "STEPFUN_SELECTED_KEY",
    key: "synthetic-launch-stepfun-key",
    url: "https://api.stepfun.ai/v1/chat/completions",
    body: { model: "stepfun-launch-model", stream: true },
    resultProvider: "stepfun-chat-completions",
    missingOption: "--provider-model-reference",
  },
  {
    name: "headless GMI configuration resolves only the selected key reference and connects the request",
    service: "gmi-cloud",
    account: "gmi-launch-account",
    model: "gmi-launch-model",
    credentialReference: "gmi-credential",
    modelReference: "gmi-model",
    label: "GMI test",
    keyVariable: "GMI_SELECTED_KEY",
    key: "synthetic-launch-gmi-key",
    url: "https://api.gmi-serving.com/v1/chat/completions",
    body: { model: "gmi-launch-model", context_length_exceeded_behavior: "error" },
    resultProvider: "gmi-cloud-chat-completions",
    missingOption: "--provider-key-env",
  },
] as const;

it.each(launches.map((launch) => [launch.name, launch] as const))("%s", async (_name, launch) => {
  const args = [
    "--provider-kind",
    "chat-completions",
    "--provider-account",
    launch.account,
    "--provider-model",
    launch.model,
    "--provider-credential-reference",
    launch.credentialReference,
    "--provider-model-reference",
    launch.modelReference,
    "--provider-label",
    launch.label,
    "--provider-key-env",
    launch.keyVariable,
    "--provider-options",
    JSON.stringify({ "chat-completions": { service: launch.service } }),
  ];
  let sends = 0;
  const fetcher: typeof fetch = async (input, init) => {
    sends++;
    expect(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).toBe(
      launch.url,
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${launch.key}`);
    if (typeof init?.body !== "string") throw new Error("expected a string request body");
    expect(object(JSON.parse(init.body))).toMatchObject(launch.body);
    return new Response(
      `data: ${JSON.stringify({ id: "launch", object: "chat.completion.chunk", created: 1800000000, model: launch.model, choices: [{ index: 0, delta: { content: "Ready" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const environment = { [launch.keyVariable]: launch.key, UNSELECTED_KEY: "not-selected" };
  const { provider } = createHeadlessProviderBindings(args, environment, fetcher);
  if (!provider || provider.kind !== "chat-completions")
    throw new Error("missing configured Chat binding");
  expect(provider).toMatchObject({
    service: launch.service,
    credentialReference: launch.credentialReference,
    modelReference: launch.modelReference,
    selection: { accountId: launch.account, apiKey: launch.key, model: launch.model },
  });
  expect(sends).toBe(0);
  const result = await requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "Hello" }] } },
    provider.fetcher,
  );
  expect(result).toMatchObject({
    status: "completed",
    provider: launch.resultProvider,
    text: "Ready",
  });
  expect(sends).toBe(1);
  expect(args).not.toContain(launch.key);
  expect(() =>
    createHeadlessProviderBindings(args, { UNSELECTED_KEY: launch.key }, fetcher),
  ).toThrow("selected provider API-key environment variable is missing or empty");
  const missingReference = args.toSpliced(args.indexOf(launch.missingOption), 2);
  expect(() => createHeadlessProviderBindings(missingReference, environment, fetcher)).toThrow(
    `${launch.missingOption} is required`,
  );
  expect(sends).toBe(1);
});
