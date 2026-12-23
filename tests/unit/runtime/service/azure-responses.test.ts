import { BLOCKED_SESSION_TITLE } from "../../../../packages/protocol/src/blocked-session.ts";
import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { type ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { createHeadlessProviderBindings } from "../../../../packages/runtime/src/service/provider-launch.ts";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
}

let rpcId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `azure-responses-${++rpcId}`, params)),
  );
}

const terminal = (client: PrivateLocalConnection, submissionId: string) =>
  notification(
    client,
    "runtime.session.terminal",
    (notice) => object(notice.params)["submissionId"] === submissionId,
  ).then((notice) => object(notice.params));

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function response(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function readCallResponse(path = "allowed/notes.txt", suffix = "allowed"): Response {
  const id = `azure-read-response-${suffix}`;
  const call: ControlObject = {
    id: `azure-read-item-${suffix}`,
    type: "function_call",
    call_id: `azure-read-call-${suffix}`,
    name: "read",
    arguments: JSON.stringify({ path }),
  };
  return response(
    event("response.output_item.added", {
      response_id: id,
      output_index: 0,
      item: { ...call, arguments: "" },
    }) +
      event("response.function_call_arguments.delta", {
        response_id: id,
        item_id: call["id"],
        output_index: 0,
        delta: call["arguments"],
      }) +
      event("response.function_call_arguments.done", {
        response_id: id,
        item_id: call["id"],
        output_index: 0,
        arguments: call["arguments"],
      }) +
      event("response.output_item.done", { response_id: id, output_index: 0, item: call }) +
      event("response.completed", {
        response_id: id,
        response: { id, status: "completed", output: [call] },
      }),
  );
}

function finalResponse(): Response {
  const id = "azure-final-response";
  const item: ControlObject = {
    id: "azure-final-message",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: "Read completed." }],
  };
  return response(
    event("response.output_item.added", {
      response_id: id,
      output_index: 0,
      item: { id: item["id"], type: "message", role: "assistant", content: [] },
    }) +
      event("response.output_text.delta", {
        response_id: id,
        item_id: item["id"],
        output_index: 0,
        content_index: 0,
        delta: "Read completed.",
      }) +
      event("response.output_text.done", {
        response_id: id,
        item_id: item["id"],
        output_index: 0,
        content_index: 0,
        text: "Read completed.",
      }) +
      event("response.output_item.done", { response_id: id, output_index: 0, item }) +
      event("response.completed", {
        response_id: id,
        response: { id, status: "completed", output: [item] },
      }),
  );
}

const fileContents = "private fixture contents\n";
const deniedContents = "must-not-be-read-or-sent\n";
const apiKey = "synthetic-azure-key-never-projected";
const resourceHost = "synthetic-resource.openai.azure.com";
const bindings = [
  {
    account: "azure-account-a",
    model: "synthetic-deployment",
    credentialReference: "azure-key-a",
    modelReference: "azure-model-a",
    resourceHost,
  },
  {
    account: "azure-account-a",
    model: "changed-deployment",
    credentialReference: "azure-key-b",
    modelReference: "azure-model-b",
    resourceHost,
  },
  {
    account: "azure-account-b",
    model: "synthetic-deployment",
    credentialReference: "azure-key-c",
    modelReference: "azure-model-c",
    resourceHost,
  },
  {
    account: "azure-account-a",
    model: "synthetic-deployment",
    credentialReference: "azure-key-d",
    modelReference: "azure-model-d",
    resourceHost: "other-resource.openai.azure.com",
  },
] as const;

/** A configured Azure runtime with one permitted directory; `script` answers each request in order. */
async function startAzure(script: (() => Response)[]) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-azure-responses-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const file = join(allowedDirectory, "notes.txt");
  const deniedFile = join(workspaceDirectory, "private.txt");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(file, fileContents);
  writeFileSync(deniedFile, deniedContents);
  onTestFinished(() => rmSync(temporary, { recursive: true, force: true }));

  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("Azure request body was unavailable");
    requests.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      headers: new Headers(init.headers),
      body: object(JSON.parse(init.body)),
    });
    const answer = script[requests.length - 1];
    if (!answer) throw new Error("Azure request count exceeded the fixture limit");
    return answer();
  };
  const launchArgs = bindings.flatMap((binding) => [
    "--provider-kind",
    "azure-responses",
    "--provider-account",
    binding.account,
    "--provider-model",
    binding.model,
    "--provider-credential-reference",
    binding.credentialReference,
    "--provider-model-reference",
    binding.modelReference,
    "--provider-label",
    `Azure ${binding.account}`,
    "--provider-key-env",
    "SYPI_AZURE_KEY",
    "--provider-options",
    JSON.stringify({ "azure-responses": { resourceHost: binding.resourceHost } }),
  ]);
  const configured = createHeadlessProviderBindings(
    launchArgs,
    { SYPI_AZURE_KEY: apiKey },
    fetcher,
  );
  const provider = configured.provider;
  if (!provider) throw new Error("Azure provider binding was not created");

  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    ...(configured.additionalProviders === undefined
      ? {}
      : { additionalProviders: configured.additionalProviders }),
    grants: [{ id: "fixture-read", directory: "allowed", operations: ["read"] }],
  });
  onTestFinished(async () => {
    await application.waitForActiveDispatches();
    await application.close();
  });
  const client = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  onTestFinished(() => client.close());
  const open = async () => object(result(await rpc(client, "client.runtime.open", {})));
  const opened = await open();
  const profileId = object(opened["profile"])["id"];
  if (typeof profileId !== "string") throw new Error("runtime profile id was unavailable");
  // File reads require explicit consent; configured grants alone do not supply it.
  await confirmReadConsent(stateDirectory, workspaceDirectory, profileId);
  const peer = createRemoteProfilePeer(client);
  const select = async (binding: (typeof bindings)[number]) => {
    await peer.selectProviderBinding(
      profileId,
      binding.credentialReference,
      binding.modelReference,
    );
    expect((await peer.saveDraft(profileId)).status).toBe("saved");
  };
  const turn = async (submissionId: string, text: string) => {
    const { selectionRevision } = await open();
    const finished = terminal(client, submissionId);
    const submitted = await client.sendFrame(
      encodeRpcRequest("client.session.submit", `${submissionId}-rpc`, {
        sequenceId: submissionId,
        payload: { text },
        selectionRevision,
      }),
    );
    expect(result(parseRpcEnvelope(submitted))).toMatchObject({
      status: "admitted",
      receipt: expect.any(Object),
    });
    return finished;
  };
  return { file, deniedFile, requests, client, opened, open, select, turn };
}

/** The permitted read every scenario starts from: one tool round and a final answer. */
const permittedRead = [() => readCallResponse(), finalResponse];
const readPermittedFile = (turn: Awaited<ReturnType<typeof startAzure>>["turn"]) =>
  turn("azure-file-turn", "Read the permitted fixture file.");

it("an azure file turn uses the configured target and keeps the call history", async () => {
  const { file, requests, client, opened, turn } = await startAzure(permittedRead);
  expect(opened["nextDestination"]).toMatchObject({
    status: "configured",
    family: "responses",
    model: "synthetic-deployment",
  });
  const publicBindings = object(
    result(await rpc(client, "client.profile.providerBindings.list", {})),
  )["bindings"];
  expect(JSON.stringify(publicBindings)).not.toContain(apiKey);

  const completed = await readPermittedFile(turn);
  expect(completed).toMatchObject({
    submissionId: "azure-file-turn",
    status: "completed",
    text: "Read completed.",
  });
  expect(JSON.stringify(completed)).not.toContain(apiKey);

  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request.url).toBe(`https://${resourceHost}/openai/v1/responses`);
    expect(request.headers.get("api-key")).toBe(apiKey);
    expect(request.headers.get("authorization")).toBeNull();
    expect(request.body["model"]).toBe("synthetic-deployment");
    expect(request.body["stream"]).toBe(true);
  }
  const firstInput = requests[0]?.body["input"];
  const continuedInput = requests[1]?.body["input"];
  expect(Array.isArray(firstInput)).toBe(true);
  expect(Array.isArray(continuedInput)).toBe(true);
  if (!Array.isArray(firstInput) || !Array.isArray(continuedInput)) {
    throw new Error("Azure request omitted Responses history");
  }
  expect(JSON.stringify(firstInput)).toContain("Read the permitted fixture file.");
  const priorReadCall = continuedInput
    .map(object)
    .find(
      (item) => item["type"] === "function_call" && item["call_id"] === "azure-read-call-allowed",
    );
  expect(priorReadCall).toMatchObject({
    type: "function_call",
    call_id: "azure-read-call-allowed",
    name: "read",
    arguments: JSON.stringify({ path: "allowed/notes.txt" }),
  });
  const priorReadOutput = continuedInput
    .map(object)
    .find(
      (item) =>
        item["type"] === "function_call_output" && item["call_id"] === "azure-read-call-allowed",
    );
  if (!priorReadOutput || typeof priorReadOutput["output"] !== "string") {
    throw new Error("Azure continuation omitted the permitted read result");
  }
  const readResult = object(JSON.parse(priorReadOutput["output"]));
  expect(readResult).toMatchObject({ status: "completed", operation: "read" });
  expect(readResult["text"]).toBe(fileContents);
  expect(readFileSync(file, "utf8")).toBe(fileContents);
  expect(JSON.stringify({ opened, publicBindings })).not.toContain(apiKey);
});

it.each(bindings.slice(1))(
  "a follow-up after switching to $modelReference is refused without a request",
  async (changedBinding) => {
    const { requests, client, open, select, turn } = await startAzure(permittedRead);
    await readPermittedFile(turn);
    await select(changedBinding);
    const staleSubmissionId = `azure-stale-${changedBinding.modelReference}`;
    const refusal = await turn(staleSubmissionId, "Continue the previous Azure conversation.");
    const failureEvidence = {
      status: refusal["status"],
      submissionId: refusal["submissionId"],
      requestCount: requests.length,
    };
    const failureMessage = JSON.stringify(failureEvidence);
    expect(refusal, failureMessage).toMatchObject({
      submissionId: staleSubmissionId,
      status: "failed",
    });
    expect(JSON.stringify(refusal)).not.toContain(apiKey);
    expect(requests.length, failureMessage).toBe(2);
    const savedView = object(result(await rpc(client, "client.runtime.open", {})));
    const savedTranscript = savedView["transcript"];
    if (!Array.isArray(savedTranscript)) {
      throw new Error("runtime view omitted the saved provider-failure transcript");
    }
    const savedFailure = savedTranscript
      .map(object)
      .find((entry) => entry["id"] === `assistant-${staleSubmissionId}`);
    expect(savedFailure).toMatchObject({
      status: "failed",
      // A session whose history belongs to another account cannot continue: the client offers a new one.
      title: BLOCKED_SESSION_TITLE,
      content: expect.stringContaining("start a new session"),
    });
  },
);

it("restoring the configured binding continues the session, where an ungranted read is denied", async () => {
  const { deniedFile, requests, select, turn } = await startAzure([
    ...permittedRead,
    () => readCallResponse("private.txt", "denied"),
    finalResponse,
  ]);
  await readPermittedFile(turn);
  await select(bindings[1]);
  expect(await turn("azure-stale", "Continue the previous Azure conversation.")).toMatchObject({
    status: "failed",
  });
  await select(bindings[0]);

  const deniedCompletion = await turn(
    "azure-denied-file-read",
    "Read the ungranted private fixture file.",
  );
  expect(deniedCompletion).toMatchObject({
    submissionId: "azure-denied-file-read",
    status: "completed",
    text: "Read completed.",
  });
  expect(JSON.stringify(deniedCompletion)).not.toContain(apiKey);
  expect(requests).toHaveLength(4);
  const deniedHistory = requests[3]?.body["input"];
  if (!Array.isArray(deniedHistory)) throw new Error("denied Azure continuation omitted history");
  const deniedCall = deniedHistory
    .map(object)
    .find(
      (item) => item["type"] === "function_call" && item["call_id"] === "azure-read-call-denied",
    );
  expect(deniedCall).toMatchObject({
    type: "function_call",
    call_id: "azure-read-call-denied",
    name: "read",
    arguments: JSON.stringify({ path: "private.txt" }),
  });
  const deniedOutput = deniedHistory
    .map(object)
    .find(
      (item) =>
        item["type"] === "function_call_output" && item["call_id"] === "azure-read-call-denied",
    );
  if (!deniedOutput || typeof deniedOutput["output"] !== "string") {
    throw new Error("denied Azure continuation omitted the denied read result");
  }
  expect(object(JSON.parse(deniedOutput["output"]))).toEqual({
    status: "denied",
    reason: "policy",
  });
  const normalizedDeniedHistory = JSON.stringify(deniedHistory).replaceAll(
    /\\{1,2}[nr]|[\r\n]/gu,
    "",
  );
  const normalizedDeniedContents = deniedContents.replaceAll(/\\{1,2}[nr]|[\r\n]/gu, "");
  expect(normalizedDeniedHistory).not.toContain(normalizedDeniedContents);
  expect(readFileSync(deniedFile, "utf8")).toBe(deniedContents);
  expect(
    requests.every((request) => request.url === `https://${resourceHost}/openai/v1/responses`),
  ).toBe(true);
  expect(requests.every((request) => request.headers.get("api-key") === apiKey)).toBe(true);
  expect(requests.every((request) => request.headers.get("authorization") === null)).toBe(true);
});
