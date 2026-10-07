import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication, type PrivateRuntimeApplication } from "./application.ts";
import { createHeadlessProviderBindings } from "./provider-launch.ts";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
}

let rpcId = 0;

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

function result(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return envelope.result;
}

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `azure-responses-${++rpcId}`, params)),
  );
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const state = object(projection["state"]);
  const submissions = state["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted the active execution");
  }
  const recent = projection["recent"];
  if (!Array.isArray(recent) || recent.length === 0) {
    throw new Error("runtime snapshot omitted its latest event");
  }
  const accepted = object(object(recent.at(-1))["event"]);
  if (accepted["kind"] !== "submission.accepted" || accepted["disposition"] !== "started") {
    throw new Error("runtime snapshot omitted its ready execution");
  }
  const submission = submissions
    .map(object)
    .find((candidate) => candidate["submissionId"] === accepted["submissionId"]);
  if (!submission || submission["terminal"] !== null || submission["disposition"] !== "started") {
    throw new Error("runtime snapshot omitted its current submission");
  }
  return object(submission["execution"]);
}

function terminal(client: PrivateLocalConnection, submissionId: string): Promise<ControlObject> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("timed out waiting for Azure Responses completion"));
    }, 5_000);
    unsubscribe = client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
        return;
      const params = object(envelope.params);
      if (params["submissionId"] !== submissionId) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(params);
    });
  });
}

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
        item_id: call["id"] as string,
        output_index: 0,
        delta: call["arguments"] as string,
      }) +
      event("response.function_call_arguments.done", {
        response_id: id,
        item_id: call["id"] as string,
        output_index: 0,
        arguments: call["arguments"] as string,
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
        item_id: item["id"] as string,
        output_index: 0,
        content_index: 0,
        delta: "Read completed.",
      }) +
      event("response.output_text.done", {
        response_id: id,
        item_id: item["id"] as string,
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

it("configured azure file turn preserves target authority and history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-azure-responses-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const file = join(allowedDirectory, "notes.txt");
  const deniedFile = join(workspaceDirectory, "private.txt");
  const fileContents = "private fixture contents\n";
  const deniedContents = "must-not-be-read-or-sent\n";
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(file, fileContents);
  writeFileSync(deniedFile, deniedContents);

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
  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("Azure request body was unavailable");
    requests.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      headers: new Headers(init.headers),
      body: object(JSON.parse(init.body)),
    });
    if (requests.length === 1) return readCallResponse();
    if (requests.length === 2) return finalResponse();
    if (requests.length === 3) return readCallResponse("private.txt", "denied");
    if (requests.length === 4) return finalResponse();
    throw new Error("Azure request count exceeded the fixture limit");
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

  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      ...(configured.additionalProviders === undefined
        ? {}
        : { additionalProviders: configured.additionalProviders }),
      grants: [{ id: "fixture-read", directory: "allowed", operations: ["read"] }],
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    expect(opened["nextDestination"]).toMatchObject({
      status: "configured",
      family: "responses",
      model: "synthetic-deployment",
    });
    const publicBindings = object(
      result(await rpc(client, "client.profile.providerBindings.list", {})),
    )["bindings"];
    expect(JSON.stringify(publicBindings)).not.toContain(apiKey);

    const submissionId = "azure-file-turn";
    const finished = terminal(client, submissionId);
    const submitted = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "azure-file-turn-rpc", {
        sequenceId: submissionId,
        payload: { text: "Read the permitted fixture file." },
        execution: executionOf(opened),
      }),
    );
    expect(result(parseRpcEnvelope(submitted))).toEqual({ status: "admitted" });
    const completed = await finished;
    expect(completed).toMatchObject({ submissionId, status: "completed", text: "Read completed." });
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

    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was unavailable");
    const peer = createRemoteProfilePeer(client);
    for (const changedBinding of bindings.slice(1)) {
      await peer.selectProviderBinding(
        profileId,
        changedBinding.credentialReference,
        changedBinding.modelReference,
      );
      expect((await peer.saveDraft(profileId)).status).toBe("saved");
      const changedProfile = object(result(await rpc(client, "client.runtime.open", {})));
      const staleSubmissionId = `azure-stale-${changedBinding.modelReference}`;
      const refused = terminal(client, staleSubmissionId);
      const staleRequest = await client.sendFrame(
        encodeRpcRequest("client.session.submit", `${staleSubmissionId}-rpc`, {
          sequenceId: staleSubmissionId,
          payload: { text: "Continue the previous Azure conversation." },
          execution: executionOf(changedProfile),
        }),
      );
      expect(result(parseRpcEnvelope(staleRequest))).toEqual({ status: "admitted" });
      const refusal = await refused;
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
        title: "saved run status",
        content:
          "Provider request failed or saved context was incompatible. Check the provider/account, or start a new session before retrying.",
      });
    }

    await peer.selectProviderBinding(
      profileId,
      bindings[0].credentialReference,
      bindings[0].modelReference,
    );
    expect((await peer.saveDraft(profileId)).status).toBe("saved");
    const restoredProfile = object(result(await rpc(client, "client.runtime.open", {})));
    const deniedSubmissionId = "azure-denied-file-read";
    const deniedFinished = terminal(client, deniedSubmissionId);
    const deniedRequest = await client.sendFrame(
      encodeRpcRequest("client.session.submit", `${deniedSubmissionId}-rpc`, {
        sequenceId: deniedSubmissionId,
        payload: { text: "Read the ungranted private fixture file." },
        execution: executionOf(restoredProfile),
      }),
    );
    expect(result(parseRpcEnvelope(deniedRequest))).toEqual({ status: "admitted" });
    const deniedCompletion = await deniedFinished;
    expect(deniedCompletion).toMatchObject({
      submissionId: deniedSubmissionId,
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
  } finally {
    await client?.close().catch(() => undefined);
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});
