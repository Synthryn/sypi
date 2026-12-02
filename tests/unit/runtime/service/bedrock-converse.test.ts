import { object, result } from "../../../helpers/service-provider-rpc.ts";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { createHash } from "node:crypto";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application/types.ts";
import { createHeadlessProviderBindings } from "../../../../packages/runtime/src/service/provider-launch.ts";

const apiKey = "synthetic-bedrock-service-key";
const accountId = "bedrock-service-account";
const model = "amazon.nova-lite-v1:0";
const region = "us-east-1";
const maxOutputTokens = 96;
const allowedPath = "allowed/notes.txt";
const initialText = "approved Bedrock note\n";
const privateText = "must never leave the denied file\n";
const replacement = "edited through a targeted Bedrock approval\n";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
}

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;
let nextRpcId = 0;

function approvalControl(value: PrivateRuntimeApproval): ControlObject {
  const principal = value.principal;
  const operation = value.operation;
  if (!principal || !operation) throw new Error("Bedrock approval omitted its model principal");
  return {
    approvalId: value.approvalId,
    approvalBinding: value.approvalBinding,
    operation,
    principal: { kind: principal.kind, provider: principal.provider, model: principal.model },
    execution: {
      profileId: value.execution.profileId,
      runId: value.execution.runId,
      generation: value.execution.generation,
      configRevision: value.execution.configRevision,
    },
    grantId: value.grantId,
    path: value.path,
    resourcePath: value.resourcePath,
    expectedRevision: value.expectedRevision,
    replacementDigest: value.replacementDigest,
    replacement: value.replacement,
  };
}

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `bedrock-service-${++nextRpcId}`, params)),
  );
}

function executionFrom(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const state = object(projection["state"]);
  const submissions = state["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted its ready execution");
  }
  return object(object(submissions.at(-1))["execution"]);
}

function terminal(client: PrivateLocalConnection, submissionId: string): Promise<ControlObject> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("timed out waiting for Bedrock service completion"));
    }, 5_000);
    unsubscribe = client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal") {
        return;
      }
      const params = object(envelope.params);
      if (params["submissionId"] !== submissionId) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(params);
    });
  });
}

function notification(client: PrivateLocalConnection, method: string): Promise<Notification> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      reject(new Error(`timed out waiting for ${method}`));
    }, 5_000);
    unsubscribe = client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== method) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(envelope);
    });
  });
}

function stringHeader(name: string, value: string): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = nameBytes.length;
  bytes.set(nameBytes, 1);
  bytes[1 + nameBytes.length] = 7;
  view.setUint16(2 + nameBytes.length, valueBytes.length, false);
  bytes.set(valueBytes, 4 + nameBytes.length);
  return bytes;
}

function eventFrame(type: string, value: ControlObject): Uint8Array {
  const headers = [
    stringHeader(":message-type", "event"),
    stringHeader(":event-type", type),
    stringHeader(":content-type", "application/json"),
  ];
  const headerLength = headers.reduce((length, header) => length + header.length, 0);
  const headerBytes = new Uint8Array(headerLength);
  let headerOffset = 0;
  for (const header of headers) {
    headerBytes.set(header, headerOffset);
    headerOffset += header.length;
  }
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const frame = new Uint8Array(16 + headerLength + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerLength, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerLength);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}

function responseFrom(frames: readonly Uint8Array[]): Response {
  const bytes = new Uint8Array(frames.reduce((length, frame) => length + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    bytes.set(frame, offset);
    offset += frame.length;
  }
  offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const next = bytes.slice(offset, offset + 13);
        offset += next.length;
        controller.enqueue(next);
      },
    }),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
}

function toolCalls(
  calls: readonly { readonly id: string; readonly name: string; readonly input: ControlObject }[],
): Uint8Array[] {
  const frames = [eventFrame("messageStart", { role: "assistant" })];
  for (const [contentBlockIndex, call] of calls.entries()) {
    const inputJson = JSON.stringify(call.input);
    if (inputJson === undefined) throw new Error("synthetic Bedrock tool input was not JSON");
    const split = Math.floor(inputJson.length / 2);
    frames.push(
      eventFrame("contentBlockStart", {
        contentBlockIndex,
        start: { toolUse: { toolUseId: call.id, name: call.name } },
      }),
      eventFrame("contentBlockDelta", {
        contentBlockIndex,
        delta: { toolUse: { input: inputJson.slice(0, split) } },
      }),
      eventFrame("contentBlockDelta", {
        contentBlockIndex,
        delta: { toolUse: { input: inputJson.slice(split) } },
      }),
      eventFrame("contentBlockStop", { contentBlockIndex }),
    );
  }
  frames.push(
    eventFrame("messageStop", { stopReason: "tool_use" }),
    eventFrame("metadata", {
      usage: {
        inputTokens: 20,
        outputTokens: 6,
        totalTokens: 26,
        cacheReadInputTokens: 2,
        cacheWriteInputTokens: 1,
      },
    }),
  );
  return frames;
}

function finalText(text: string): Uint8Array[] {
  return [
    eventFrame("messageStart", { role: "assistant" }),
    eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text } }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("messageStop", { stopReason: "end_turn" }),
    eventFrame("metadata", { usage: { inputTokens: 24, outputTokens: 8, totalTokens: 32 } }),
  ];
}

function revision(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function launchArgs(selectedRegion: string) {
  return [
    "--provider-kind",
    "bedrock-converse",
    "--provider-account",
    accountId,
    "--provider-model",
    model,
    "--provider-credential-reference",
    "bedrock-key-reference",
    "--provider-model-reference",
    "bedrock-model-reference",
    "--provider-label",
    "Private Bedrock",
    "--provider-key-env",
    "SYPI_BEDROCK_SYNTHETIC_KEY",
    "--provider-options",
    JSON.stringify({ "bedrock-converse": { region: selectedRegion, maxOutputTokens } }),
  ];
}

function containsText(directory: string, expected: string): boolean {
  return readdirSync(directory, { withFileTypes: true }).some((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return containsText(path, expected);
    return readFileSync(path).includes(Buffer.from(expected));
  });
}

it("configured bedrock turn binds explicit bearer destination", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-bedrock-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const allowedFile = join(allowedDirectory, "notes.txt");
  const privateFile = join(workspaceDirectory, "private.txt");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(allowedFile, initialText);
  writeFileSync(privateFile, privateText);

  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("Bedrock request body was not serialized");
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url, headers: new Headers(init.headers), body: object(JSON.parse(init.body)) });
    switch (requests.length) {
      case 1:
        return responseFrom(
          toolCalls([
            { id: "service-read-allowed", name: "read", input: { path: allowedPath } },
            { id: "service-read-denied", name: "read", input: { path: "private.txt" } },
          ]),
        );
      case 2:
        return responseFrom(
          toolCalls([
            {
              id: "service-edit-approval",
              name: "edit",
              input: {
                path: allowedPath,
                expectedRevision: revision(initialText),
                replacement,
              },
            },
          ]),
        );
      case 3:
        return responseFrom(finalText("Read and approved the selected note."));
      default:
        throw new Error("Bedrock service exceeded the synthetic request limit");
    }
  };

  const environment: Record<string, string | undefined> = { SYPI_BEDROCK_SYNTHETIC_KEY: apiKey };
  const args = launchArgs(region);
  const configured = createHeadlessProviderBindings(args, environment, fetcher);
  const provider = configured.provider;
  if (!provider) throw new Error("Bedrock provider binding was not created");
  expect(provider).toMatchObject({
    kind: "bedrock-converse",
    selection: { accountId, model, region },
    maxOutputTokens,
  });
  expect(args.includes(apiKey)).toBe(false);
  expect(() =>
    createHeadlessProviderBindings(launchArgs("cn-north-1"), environment, fetcher),
  ).toThrow(/commercial AWS region/u);
  const invalidTokenArgs = launchArgs(region);
  const optionsIndex = invalidTokenArgs.indexOf("--provider-options");
  if (optionsIndex < 0) throw new Error("Bedrock provider options were missing");
  invalidTokenArgs[optionsIndex + 1] = JSON.stringify({
    "bedrock-converse": { region, maxOutputTokens: 0 },
  });
  expect(() => createHeadlessProviderBindings(invalidTokenArgs, environment, fetcher)).toThrow(
    /positive safe integer/u,
  );
  expect(requests).toHaveLength(0);
  environment["SYPI_BEDROCK_SYNTHETIC_KEY"] = "must-not-replace-the-selected-key";

  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let approvalClient: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "bedrock-workspace", directory: "allowed", operations: ["read", "edit"] }],
    });
    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    approvalClient = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was missing");
    expect(opened["nextDestination"]).toMatchObject({
      profileId,
      status: "configured",
      family: "bedrock-converse",
      model,
    });
    expect(requests).toHaveLength(0);

    const submissionId = "bedrock-configured-service-turn";
    const completed = terminal(client, submissionId);
    const approvalPending = notification(client, "runtime.approval.pending");
    const usageNotice = notification(client, "runtime.session.usage");
    executionFrom(opened);
    const submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", `${submissionId}-rpc`, {
        sequenceId: submissionId,
        payload: { text: "Read the note, inspect the denied path, and edit the permitted note." },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    expect(result(parseRpcEnvelope(await submissionPromise))).toMatchObject({ status: "admitted" });
    await approvalPending;
    expect(requests).toHaveLength(1);
    expect(readFileSync(allowedFile, "utf8")).toBe(initialText);

    const approvalPeer = createRemoteProfilePeer(approvalClient);
    const readWorkspace = await approvalPeer.openWorkspace();
    const readApproval = readWorkspace.pendingApproval;
    if (!readApproval) throw new Error("Bedrock read approval was not projected to the user");
    expect(readApproval).toMatchObject({
      operation: "read",
      path: allowedPath,
      resourcePath: allowedFile,
      principal: { kind: "model", provider: "bedrock-converse", model },
    });
    const editPending = notification(client, "runtime.approval.pending");
    await approvalPeer.decideApproval(readApproval, "allow-once");
    await editPending;
    expect(requests).toHaveLength(2);
    const workspace = await approvalPeer.openWorkspace();
    expect(workspace.nextDestination).toMatchObject({
      profileId,
      status: "configured",
      family: "bedrock-converse",
      model,
    });
    const approval = workspace.pendingApproval;
    if (!approval) throw new Error("Bedrock edit approval was not projected to the user");
    expect(approval).toMatchObject({
      operation: "edit",
      principal: { kind: "model", provider: "bedrock-converse", model },
      path: allowedPath,
      resourcePath: allowedFile,
      expectedRevision: revision(initialText),
      replacementDigest: revision(replacement),
      replacement,
    });
    const wrongTarget = await rpc(approvalClient, "client.approval.decide", {
      approval: { ...approvalControl(approval), path: "allowed/other.txt" },
      decision: "allow-once",
    });
    expect(wrongTarget).toMatchObject({
      kind: "response",
      error: { code: -32007, message: "approval decision conflicts or could not commit" },
    });
    expect(readFileSync(allowedFile, "utf8")).toBe(initialText);
    await approvalPeer.decideApproval(approval, "allow-once");
    const submitted = parseRpcEnvelope(await submissionPromise);
    expect(result(submitted)).toMatchObject({ status: "admitted", receipt: expect.any(Object) });
    const terminalResult = await completed;
    expect(terminalResult).toMatchObject({
      submissionId,
      status: "completed",
      text: "Read and approved the selected note.",
    });
    expect(readFileSync(allowedFile, "utf8")).toBe(replacement);

    const usage = object((await usageNotice).params);
    expect(usage).toMatchObject({ submissionId });
    expect(object(usage["execution"])).toEqual(approval.execution);
    const usageCalls = usage["calls"];
    if (!Array.isArray(usageCalls)) throw new Error("Bedrock usage calls were not published");
    expect(usageCalls).toHaveLength(3);
    expect(object(usageCalls[0])).toMatchObject({
      request: 1,
      provider: "bedrock-converse",
      inputTokens: 20,
      outputTokens: 6,
      totalTokens: 26,
      cacheReadInputTokens: 2,
      cacheWriteInputTokens: 1,
    });
    expect(object(usageCalls[1])).toMatchObject({
      request: 2,
      provider: "bedrock-converse",
      inputTokens: 20,
      outputTokens: 6,
      totalTokens: 26,
      cacheReadInputTokens: 2,
      cacheWriteInputTokens: 1,
    });
    expect(object(usageCalls[2])).toMatchObject({
      request: 3,
      provider: "bedrock-converse",
      inputTokens: 24,
      outputTokens: 8,
      totalTokens: 32,
      cacheReadInputTokens: null,
      cacheWriteInputTokens: null,
    });

    const route = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/converse-stream`;
    expect(requests).toHaveLength(3);
    expect(requests.map(({ url }) => url)).toEqual([route, route, route]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual(
      Array(3).fill(`Bearer ${apiKey}`),
    );
    expect(requests.map(({ headers }) => headers.get("accept"))).toEqual(
      Array(3).fill("application/vnd.amazon.eventstream"),
    );
    expect(requests.map(({ headers }) => headers.get("content-type"))).toEqual(
      Array(3).fill("application/json"),
    );
    expect(
      requests.every(
        ({ body }) => object(body["inferenceConfig"])["maxTokens"] === maxOutputTokens,
      ),
    ).toBe(true);
    expect(
      requests.every(
        ({ body }) => !Object.hasOwn(body, "modelId") && !Object.hasOwn(body, "region"),
      ),
    ).toBe(true);
    expect(JSON.stringify(requests.map(({ body }) => body))).not.toContain(privateText);
    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation))
      throw new Error("Bedrock service omitted continuation history");
    expect(continuation).toHaveLength(3);
    const assistantContent = object(continuation[1])["content"];
    if (!Array.isArray(assistantContent)) throw new Error("Bedrock assistant content was missing");
    const firstTool = object(object(assistantContent[0])["toolUse"]);
    expect(firstTool).toMatchObject({ toolUseId: "service-read-allowed", name: "read" });
    const secondTool = object(object(assistantContent[1])["toolUse"]);
    expect(secondTool).toMatchObject({ toolUseId: "service-read-denied", name: "read" });
    const firstResultMessage = object(continuation[2]);
    expect(firstResultMessage["role"]).toBe("user");
    const firstResultContent = firstResultMessage["content"];
    if (!Array.isArray(firstResultContent))
      throw new Error("native Bedrock read result was missing");
    expect(firstResultContent).toHaveLength(2);
    const firstResult = object(object(firstResultContent[0])["toolResult"]);
    expect(firstResult).toMatchObject({ toolUseId: "service-read-allowed" });
    const firstResultBlocks = firstResult["content"];
    if (!Array.isArray(firstResultBlocks))
      throw new Error("native Bedrock tool result content was missing");
    const firstResultText = object(firstResultBlocks[0])["text"];
    if (typeof firstResultText !== "string")
      throw new Error("Bedrock read result text was missing");
    expect(JSON.parse(firstResultText)).toMatchObject({ status: "completed", text: initialText });

    const deniedResult = object(object(firstResultContent[1])["toolResult"]);
    expect(deniedResult).toMatchObject({ toolUseId: "service-read-denied" });
    const deniedResultBlocks = deniedResult["content"];
    if (!Array.isArray(deniedResultBlocks))
      throw new Error("Bedrock denied tool result content was missing");
    const deniedText = object(deniedResultBlocks[0])["text"];
    if (typeof deniedText !== "string") throw new Error("Bedrock denial text was missing");
    expect(JSON.parse(deniedText)).toMatchObject({ status: "denied" });

    const deniedMessages = requests[1]?.body["messages"];
    if (!Array.isArray(deniedMessages)) throw new Error("Bedrock denial history was missing");
    expect(deniedMessages).toHaveLength(3);

    const publicProjection = JSON.stringify({ opened, workspace, approval, terminalResult });
    expect(publicProjection).not.toContain(apiKey);
    await client.close();
    client = undefined;
    await approvalClient.close();
    approvalClient = undefined;
    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;
    expect(containsText(stateDirectory, apiKey)).toBe(false);
  } finally {
    if (approvalClient) {
      const snapshot = object(result(await rpc(approvalClient, "client.runtime.open", {})));
      if (snapshot["activeStop"])
        await rpc(approvalClient, "client.session.stop", object(snapshot["activeStop"]));
    }
    await client?.close().catch(() => undefined);
    await approvalClient?.close().catch(() => undefined);
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});
