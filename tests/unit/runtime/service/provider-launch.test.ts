import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { createHeadlessProviderBindings } from "../../../../packages/runtime/src/service/provider-launch.ts";

interface CapturedRequest {
  readonly url: string;
  readonly authorization: string | null;
  readonly model: ControlValue | undefined;
}

let requestId = 0;

function modelFromBody(body: ControlObject): string {
  const model = body["model"];
  if (typeof model !== "string") throw new Error("provider request omitted its selected model");
  return model;
}

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `provider-launch-${++requestId}`, params)),
  );
}

async function waitForTerminal(
  client: PrivateLocalConnection,
  submissionId: string,
): Promise<ControlObject> {
  const notice = await notification(
    client,
    "runtime.session.terminal",
    (candidate) => object(candidate.params)["submissionId"] === submissionId,
  );
  return object(notice.params);
}

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function responsesResult(model: string): Response {
  const id = `provider-launch-${model}`;
  const itemId = `${id}-message`;
  const text = "Configured provider answer.";
  const item: ControlObject = {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  const stream =
    event("response.output_item.added", {
      response_id: id,
      output_index: 0,
      item: { id: itemId, type: "message", role: "assistant", content: [] },
    }) +
    event("response.output_text.delta", {
      response_id: id,
      output_index: 0,
      content_index: 0,
      item_id: itemId,
      delta: text,
    }) +
    event("response.output_text.done", {
      response_id: id,
      output_index: 0,
      content_index: 0,
      item_id: itemId,
      text,
    }) +
    event("response.output_item.done", { response_id: id, output_index: 0, item }) +
    event("response.completed", {
      response_id: id,
      response: { id, status: "completed", output: [item] },
    });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

function chatResult(model: string): Response {
  return new Response(
    `data: ${JSON.stringify({
      id: "provider-launch-chat",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta: { content: "Configured chat answer." }, finish_reason: "stop" }],
    })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function filesContain(directory: string, value: string): boolean {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (filesContain(path, value)) return true;
    } else if (entry.isFile() && readFileSync(path).includes(Buffer.from(value))) {
      return true;
    }
  }
  return false;
}

function errorMessage(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : "unknown error";
  }
  return "";
}

function providerGroup(
  kind: string,
  account: string,
  model: string,
  credentialReference: string,
  modelReference: string,
  label: string,
  keyEnvironmentVariable?: string,
  optionsJson?: string,
): string[] {
  return [
    "--provider-kind",
    kind,
    "--provider-account",
    account,
    "--provider-model",
    model,
    "--provider-credential-reference",
    credentialReference,
    "--provider-model-reference",
    modelReference,
    "--provider-label",
    label,
    ...(keyEnvironmentVariable === undefined ? [] : ["--provider-key-env", keyEnvironmentVariable]),
    ...(optionsJson === undefined ? [] : ["--provider-options", optionsJson]),
  ];
}

const primaryKey = "synthetic-primary-key";
const alternateKey = "synthetic-alternate-key";
const keys = { HEADLESS_PRIMARY_KEY: primaryKey, HEADLESS_ALTERNATE_KEY: alternateKey };
const primaryArgs = providerGroup(
  "responses",
  "account-primary",
  "model-primary",
  "credential-primary",
  "model-primary-ref",
  "Primary provider",
  "HEADLESS_PRIMARY_KEY",
);
const noRequest: typeof fetch = async () => {
  throw new Error("provider launch must not make a request");
};

it("launch flags that are malformed or carry a credential are refused without echoing it", () => {
  const malformedSentinel = "synthetic-malformed-sentinel";
  const secretMetadataGroups = [
    providerGroup(
      "responses",
      "account-secret-model",
      primaryKey,
      "credential-secret-model",
      "model-secret-model",
      "Secret model",
      "HEADLESS_PRIMARY_KEY",
    ),
    providerGroup(
      "responses",
      primaryKey,
      "model-secret-account",
      "credential-secret-account",
      "model-secret-account",
      "Secret account",
      "HEADLESS_PRIMARY_KEY",
    ),
  ];
  for (const group of secretMetadataGroups) {
    const diagnostic = errorMessage(() => createHeadlessProviderBindings(group, keys, noRequest));
    expect(diagnostic).toBe("provider metadata must not contain credential bytes");
    expect(diagnostic.includes(primaryKey)).toBe(false);
  }

  const malformedArgs = providerGroup(
    "chat-completions",
    "account-malformed",
    "model-malformed",
    "credential-malformed",
    "model-malformed-ref",
    "Malformed provider",
    "HEADLESS_ALTERNATE_KEY",
    `{"chat-completions":{"service":"mistral"},"apiKey":"${malformedSentinel}"`,
  );
  const malformedError = errorMessage(() =>
    createHeadlessProviderBindings(malformedArgs, keys, noRequest),
  );
  expect(malformedError).toBe("--provider-options must be valid JSON");
  expect(malformedError.includes(malformedSentinel)).toBe(false);

  const duplicateNamespaceArgs = providerGroup(
    "chat-completions",
    "account-duplicate-options",
    "model-duplicate-options",
    "credential-duplicate-options",
    "model-duplicate-options-ref",
    "Duplicate options",
    "HEADLESS_ALTERNATE_KEY",
    '{"chat-completions":{"service":"mistral"},"chat-completions":{"service":"openai"}}',
  );
  expect(
    errorMessage(() => createHeadlessProviderBindings(duplicateNamespaceArgs, keys, noRequest)),
  ).toBe("--provider-options must be valid JSON");

  const selectionOverrideArgs = providerGroup(
    "chat-completions",
    "account-override",
    "model-override",
    "credential-override",
    "model-override-ref",
    "Override provider",
    "HEADLESS_ALTERNATE_KEY",
    JSON.stringify({ "chat-completions": { service: "mistral" }, selection: { model: "wrong" } }),
  );
  expect(
    errorMessage(() => createHeadlessProviderBindings(selectionOverrideArgs, keys, noRequest)),
  ).toBe("--provider-options must contain only the selected provider namespace");

  expect(
    errorMessage(() =>
      createHeadlessProviderBindings(
        [...primaryArgs, "--provider-model", "duplicate-model"],
        keys,
        noRequest,
      ),
    ),
  ).toBe("--provider-model may be supplied only once per provider group");

  const duplicateBindingsArgs = [
    ...primaryArgs,
    ...providerGroup(
      "responses",
      "account-second",
      "model-second",
      "credential-primary",
      "model-primary-ref",
      "Duplicate binding",
      "MISSING_KEY",
    ),
  ];
  expect(
    errorMessage(() => createHeadlessProviderBindings(duplicateBindingsArgs, {}, noRequest)),
  ).toBe("provider credential/model reference pairs must be unique");
  expect(errorMessage(() => createHeadlessProviderBindings(primaryArgs, {}, noRequest))).toBe(
    "selected provider API-key environment variable is missing or empty",
  );
  for (const invalidApiKey of [" ", "line\nbreak", "k".repeat(8193)]) {
    const diagnostic = errorMessage(() =>
      createHeadlessProviderBindings(
        primaryArgs,
        { HEADLESS_PRIMARY_KEY: invalidApiKey },
        noRequest,
      ),
    );
    expect(diagnostic).toBe(
      "selected provider API-key environment variable contains an invalid value",
    );
  }

  const incompleteArgs = providerGroup(
    "responses",
    "account-incomplete",
    "model-incomplete",
    "credential-incomplete",
    "model-incomplete-ref",
    "Incomplete provider",
    "HEADLESS_PRIMARY_KEY",
  );
  incompleteArgs.splice(incompleteArgs.indexOf("--provider-account"), 2);
  expect(errorMessage(() => createHeadlessProviderBindings(incompleteArgs, keys, noRequest))).toBe(
    "--provider-account is required",
  );

  const oversizedOptionsArgs = providerGroup(
    "chat-completions",
    "account-large-options",
    "model-large-options",
    "credential-large-options",
    "model-large-options-ref",
    "Large options",
    "HEADLESS_ALTERNATE_KEY",
    " ".repeat(16_385),
  );
  expect(
    errorMessage(() => createHeadlessProviderBindings(oversizedOptionsArgs, keys, noRequest)),
  ).toBe("--provider-options exceeds 16384 bytes");

  const invalidRawNewlineArgs = providerGroup(
    "chat-completions",
    "account-invalid-newline",
    "model-invalid-newline",
    "credential-invalid-newline",
    "model-invalid-newline-ref",
    "Invalid newline",
    undefined,
    `{"chat-completions":{"service":"local","local":{"endpoint":"http://127.0.0.1:11434/v1/chat/completions","capabilities":"none
"}}}`,
  );
  expect(
    errorMessage(() => createHeadlessProviderBindings(invalidRawNewlineArgs, {}, noRequest)),
  ).toBe("--provider-options must be valid JSON");
});

it("a local endpoint needs no key and refuses a key variable", () => {
  const localOptions = `{
  "chat-completions": {
    "service": "local",
    "local": {
      "endpoint": "http://127.0.0.1:11434/v1/chat/completions",
      "capabilities": "none"
    }
  }
}`;
  const localArgs = providerGroup(
    "chat-completions",
    "account-local",
    "model-local",
    "credential-local",
    "model-local-ref",
    "Local provider",
    undefined,
    localOptions,
  );
  const localBindings = createHeadlessProviderBindings(localArgs, {}, noRequest);
  expect(localBindings.provider?.selection.apiKey).toBe("");
  expect(
    errorMessage(() =>
      createHeadlessProviderBindings(
        [...localArgs.slice(0, -2), "--provider-key-env", "LOCAL_KEY", ...localArgs.slice(-2)],
        { LOCAL_KEY: "synthetic-local-key" },
        noRequest,
      ),
    ),
  ).toBe("local chat-completions must not select an API-key environment variable");
});

it("each native provider kind takes the options of its own namespace", () => {
  const families = [
    {
      kind: "xai-responses",
      expected: { kind: "xai-responses", selection: { service: "xai" } },
    },
    {
      kind: "meta-responses",
      options: JSON.stringify({
        "meta-responses": {
          reasoning: { effort: "high" },
          maxOutputTokens: 4096,
          promptCacheRetention: "24h",
        },
      }),
      expected: {
        kind: "meta-responses",
        selection: {
          service: "meta",
          metaOptions: {
            reasoning: { effort: "high" },
            maxOutputTokens: 4096,
            promptCacheRetention: "24h",
          },
        },
      },
    },
    {
      kind: "messages",
      options: JSON.stringify({ messages: { maxOutputTokens: 128 } }),
      expected: { kind: "messages", maxOutputTokens: 128 },
    },
    {
      kind: "generate-content",
      options: JSON.stringify({ "generate-content": { maxOutputTokens: 256 } }),
      expected: { kind: "generate-content", maxOutputTokens: 256 },
    },
  ] as const;
  for (const family of families) {
    const { kind, expected } = family;
    const options = "options" in family ? family.options : undefined;
    const configured = createHeadlessProviderBindings(
      providerGroup(
        kind,
        `account-${kind}`,
        `model-${kind}`,
        `credential-${kind}`,
        `model-${kind}-ref`,
        `Configured ${kind}`,
        "HEADLESS_PRIMARY_KEY",
        options,
      ),
      keys,
      noRequest,
    ).provider;
    if (!configured) throw new Error("provider group was not configured");
    expect(configured).toMatchObject(expected);
  }
});

it("turns use the selected binding as launched, and keys reach neither clients nor disk", async () => {
  const environment = { ...keys };
  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("provider request body was unavailable");
    const body = object(JSON.parse(init.body));
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({
      url,
      authorization: new Headers(init.headers).get("authorization"),
      model: body["model"],
    });
    if (url === "https://api.openai.com/v1/responses") {
      return responsesResult(modelFromBody(body));
    }
    if (url === "https://api.mistral.ai/v1/chat/completions") {
      return chatResult(modelFromBody(body));
    }
    throw new Error("unexpected provider request");
  };

  const alternateArgs = providerGroup(
    "chat-completions",
    "account-alternate",
    "model-alternate",
    "credential-alternate",
    "model-alternate-ref",
    "Alternate provider",
    "HEADLESS_ALTERNATE_KEY",
    '{ "chat-completions" : { "service" : "mistral" } }',
  );
  const args = [...primaryArgs, ...alternateArgs];
  const bindings = createHeadlessProviderBindings(args, environment, fetcher);
  if (!bindings.provider || !bindings.additionalProviders) {
    throw new Error("provider launch did not preserve both configured bindings");
  }

  environment.HEADLESS_PRIMARY_KEY = "mutated-primary-key";
  environment.HEADLESS_ALTERNATE_KEY = "mutated-alternate-key";
  args.splice(
    args.indexOf("--provider-options") + 1,
    1,
    JSON.stringify({ "chat-completions": { service: "openai" } }),
  );

  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-provider-launch-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;

  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: bindings.provider,
      additionalProviders: bindings.additionalProviders,
    });
    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(client);
    const initial = object(result(await rpc(client, "client.runtime.open", {})));
    const profileId = object(initial["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime snapshot omitted its profile id");
    expect(initial["nextDestination"]).toMatchObject({
      profileId,
      status: "configured",
      family: "responses",
      model: "model-primary",
    });
    const providerSummaries = await peer.listProviderBindings();
    expect(providerSummaries).toEqual([
      {
        label: "Primary provider",
        credentialReference: "credential-primary",
        modelReference: "model-primary-ref",
        contextLimits: {
          contextWindow: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "model limits unavailable",
        },
        family: "responses",
        model: "model-primary",
      },
      {
        label: "Alternate provider",
        credentialReference: "credential-alternate",
        modelReference: "model-alternate-ref",
        contextLimits: {
          contextWindow: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "model limits unavailable",
        },
        family: "mistral",
        model: "model-alternate",
      },
    ]);
    expect(requests).toHaveLength(0);

    const firstTerminal = waitForTerminal(client, "launch-primary");
    const firstRequest = client.sendFrame(
      encodeRpcRequest("client.session.submit", "launch-primary-rpc", {
        sequenceId: "launch-primary",
        payload: { text: "Use the selected primary provider." },
        selectionRevision: initial["selectionRevision"],
      }),
    );
    const [firstFrame, firstReceipt] = await Promise.all([firstRequest, firstTerminal]);
    expect(result(parseRpcEnvelope(firstFrame))).toMatchObject({
      status: "admitted",
      receipt: expect.any(Object),
    });
    expect(firstReceipt).toMatchObject({ submissionId: "launch-primary", status: "completed" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://api.openai.com/v1/responses",
      authorization: `Bearer ${primaryKey}`,
      model: "model-primary",
    });

    const staleReplay = await rpc(client, "client.session.submit", {
      sequenceId: "launch-primary",
      payload: { text: "Use the selected primary provider." },
      selectionRevision: initial["selectionRevision"],
    });
    expect(staleReplay).toMatchObject({
      kind: "response",
      result: { status: "admitted", receipt: expect.any(Object) },
    });
    expect(requests).toHaveLength(1);

    const current = object(result(await rpc(client, "client.runtime.open", {})));
    const duplicate = result(
      await rpc(client, "client.session.submit", {
        sequenceId: "launch-primary",
        payload: { text: "Use the selected primary provider." },
        selectionRevision: current["selectionRevision"],
      }),
    );
    expect(duplicate).toMatchObject({ status: "admitted", receipt: expect.any(Object) });
    expect(requests).toHaveLength(1);

    const selectedProfile = await peer.selectProviderBinding(
      profileId,
      "credential-alternate",
      "model-alternate-ref",
    );
    expect((await peer.saveDraft(profileId)).status).toBe("saved");
    const alternate = object(result(await rpc(client, "client.runtime.open", {})));
    expect(alternate["nextDestination"]).toMatchObject({
      profileId,
      status: "configured",
      family: "chat-completions",
      model: "model-alternate",
    });
    expect(requests).toHaveLength(1);

    const secondTerminal = waitForTerminal(client, "launch-alternate");
    const secondRequest = client.sendFrame(
      encodeRpcRequest("client.session.submit", "launch-alternate-rpc", {
        sequenceId: "launch-alternate",
        payload: { text: "Use the selected alternate provider." },
        selectionRevision: alternate["selectionRevision"],
      }),
    );
    const [secondFrame, secondReceipt] = await Promise.all([secondRequest, secondTerminal]);
    expect(result(parseRpcEnvelope(secondFrame))).toMatchObject({
      status: "admitted",
      receipt: expect.any(Object),
    });
    expect(secondReceipt).toMatchObject({ submissionId: "launch-alternate", status: "completed" });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({
      url: "https://api.mistral.ai/v1/chat/completions",
      authorization: `Bearer ${alternateKey}`,
      model: "model-alternate",
    });

    const publicProjection = JSON.stringify({
      initial,
      alternate,
      providerSummaries,
      selectedProfile,
      firstReceipt,
      secondReceipt,
    });
    expect(publicProjection.includes(primaryKey)).toBe(false);
    expect(publicProjection.includes(alternateKey)).toBe(false);

    await client.close();
    client = undefined;
    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;

    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: bindings.provider,
      additionalProviders: bindings.additionalProviders,
    });
    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const reopened = object(result(await rpc(client, "client.runtime.open", {})));
    expect(reopened["nextDestination"]).toMatchObject({
      profileId,
      status: "configured",
      family: "chat-completions",
      model: "model-alternate",
    });
    expect(requests).toHaveLength(2);
    await client.close();
    client = undefined;
    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;

    expect(filesContain(stateDirectory, primaryKey)).toBe(false);
    expect(filesContain(stateDirectory, alternateKey)).toBe(false);
  } finally {
    await client?.close().catch(() => undefined);
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("azure launch resolves only explicit key references", () => {
  const key = "synthetic-azure-key";
  const options = JSON.stringify({
    "azure-responses": { resourceHost: "synthetic-resource.openai.azure.com" },
  });
  const args = providerGroup(
    "azure-responses",
    "account-azure",
    "synthetic-deployment",
    "credential-azure",
    "model-azure",
    "Azure synthetic",
    "AZURE_SELECTED_KEY",
    options,
  );
  let requests = 0;
  const fetcher: typeof fetch = async () => {
    requests++;
    throw new Error("provider launch must not make a request");
  };
  const bindings = createHeadlessProviderBindings(
    args,
    { AZURE_SELECTED_KEY: key, UNSELECTED_KEY: "must-not-be-used" },
    fetcher,
  );
  expect(bindings.provider).toMatchObject({
    kind: "azure-responses",
    selection: {
      accountId: "account-azure",
      apiKey: key,
      model: "synthetic-deployment",
      service: "azure",
      azureResourceHost: "synthetic-resource.openai.azure.com",
    },
  });
  expect(args).not.toContain(key);
  expect(requests).toBe(0);

  const implicitArgs = providerGroup(
    "azure-responses",
    "account-azure",
    "synthetic-deployment",
    "credential-azure",
    "model-azure",
    "Azure synthetic",
    undefined,
    options,
  );
  expect(
    errorMessage(() =>
      createHeadlessProviderBindings(implicitArgs, { AZURE_SELECTED_KEY: key }, fetcher),
    ),
  ).toBe("--provider-key-env is required for the selected provider");
  expect(
    errorMessage(() => createHeadlessProviderBindings(args, { UNSELECTED_KEY: key }, fetcher)),
  ).toBe("selected provider API-key environment variable is missing or empty");

  const invalidDestination = providerGroup(
    "azure-responses",
    "account-azure",
    "synthetic-deployment",
    "credential-azure",
    "model-azure",
    "Azure synthetic",
    "AZURE_SELECTED_KEY",
    JSON.stringify({ "azure-responses": { resourceHost: "https://evil.example/path" } }),
  );
  expect(
    errorMessage(() =>
      createHeadlessProviderBindings(invalidDestination, { AZURE_SELECTED_KEY: key }, fetcher),
    ),
  ).toBe("Azure Responses resourceHost is invalid");
  const credentialDestination = providerGroup(
    "azure-responses",
    "account-azure",
    "synthetic-deployment",
    "credential-azure",
    "model-azure",
    "Azure synthetic",
    "AZURE_SELECTED_KEY",
    JSON.stringify({ "azure-responses": { resourceHost: `${key}.openai.azure.com` } }),
  );
  expect(
    errorMessage(() =>
      createHeadlessProviderBindings(credentialDestination, { AZURE_SELECTED_KEY: key }, fetcher),
    ),
  ).toBe("provider metadata must not contain credential bytes");
  expect(requests).toBe(0);
});
