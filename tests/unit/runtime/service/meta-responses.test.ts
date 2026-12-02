import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { createHeadlessProviderBindings } from "../../../../packages/runtime/src/service/provider-launch.ts";

function result(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error("private runtime request failed");
  }
  return envelope.result;
}

let requestId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `meta-${method}-${++requestId}`, params)),
  );
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const state = object(projection["state"]);
  const submissions = state["submissions"];
  const recent = projection["recent"];
  if (!Array.isArray(submissions) || !Array.isArray(recent) || recent.length === 0) {
    throw new Error("runtime snapshot omitted its current submission");
  }
  const lastEvent = object(object(recent.at(-1))["event"]);
  const submissionId = lastEvent["submissionId"];
  if (lastEvent["kind"] !== "submission.accepted" || typeof submissionId !== "string") {
    throw new Error("runtime snapshot did not end with an accepted submission");
  }
  const submission = submissions
    .map(object)
    .find((entry) => entry["submissionId"] === submissionId);
  if (!submission || submission["disposition"] !== "started" || submission["terminal"] !== null) {
    throw new Error("runtime snapshot omitted its ready submission");
  }
  return object(submission["execution"]);
}

function waitForTerminal(
  client: PrivateLocalConnection,
  submissionId: string,
): Promise<ControlObject> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("timed out waiting for the Meta provider receipt"));
    }, 5_000);
    unsubscribe = client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
        return;
      const params = object(envelope.params);
      if (params["submissionId"] !== submissionId) return;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(params);
    });
  });
}

function item(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function response(id: string, output: readonly ControlObject[]): Response {
  const events: string[] = [];
  for (const [outputIndex, value] of output.entries()) {
    events.push(
      item("response.output_item.added", {
        response_id: id,
        output_index: outputIndex,
        item: value,
      }),
    );
    if (value["type"] === "function_call") {
      events.push(
        item("response.function_call_arguments.done", {
          response_id: id,
          output_index: outputIndex,
          item_id: value["id"],
          arguments: value["arguments"],
        }),
      );
    }
    events.push(
      item("response.output_item.done", {
        response_id: id,
        output_index: outputIndex,
        item: value,
      }),
    );
  }
  events.push(
    item("response.completed", {
      response_id: id,
      response: { id, status: "completed", output, usage: { input_tokens: 87, output_tokens: 18 } },
    }),
  );
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

function message(id: string, text: string, phase?: "commentary"): ControlObject {
  return {
    id,
    type: "message",
    status: "completed",
    role: "assistant",
    ...(phase === undefined ? {} : { phase }),
    content: [{ type: "output_text", text, annotations: [] }],
  };
}

function call(id: string, callId: string, name: string, args: string): ControlObject {
  return { id, type: "function_call", call_id: callId, name, arguments: args };
}

function requestBody(init: RequestInit | undefined): ControlObject {
  if (typeof init?.body !== "string") throw new Error("Meta request body was not serialized");
  return object(JSON.parse(init.body));
}

it("private Meta profile keeps stateless tool replay and terminal receipts", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-meta-profile-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const file = join(workspaceDirectory, "allowed", "notes.txt");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true });
  writeFileSync(file, "private notes\n");

  const key = "synthetic-meta-profile-key";
  const fileRevision = `sha256:${createHash("sha256").update("private notes\n").digest("hex")}`;
  const requests: { url: string; headers: Headers; body: ControlObject }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const rawUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    requests.push({ url: rawUrl, headers: new Headers(init?.headers), body: requestBody(init) });
    if (requests.length === 1) {
      return response("resp-meta-profile-1", [
        {
          id: "rs-meta-profile-1",
          type: "reasoning",
          summary: [],
          encrypted_content: "opaque-profile-ciphertext",
        },
        message("msg-meta-profile-commentary", "I will read the file first.", "commentary"),
        call("fc-meta-profile-read", "meta-profile-read", "read", '{"path":"allowed/notes.txt"}'),
        call(
          "fc-meta-profile-edit",
          "meta-profile-edit",
          "edit",
          JSON.stringify({
            path: "allowed/notes.txt",
            expectedRevision: fileRevision,
            replacement: "must not be written\n",
          }),
        ),
      ]);
    }
    return response("resp-meta-profile-2", [message("msg-meta-profile-final", "Read only.")]);
  };
  const options = {
    reasoning: { effort: "high" },
    maxOutputTokens: 2048,
    promptCacheRetention: "24h",
  };
  const bindings = createHeadlessProviderBindings(
    [
      "--provider-kind",
      "meta-responses",
      "--provider-account",
      "meta-account",
      "--provider-model",
      "meta-model",
      "--provider-credential-reference",
      "meta-credential",
      "--provider-model-reference",
      "meta-model-reference",
      "--provider-label",
      "Meta profile",
      "--provider-key-env",
      "META_TEST_KEY",
      "--provider-options",
      JSON.stringify({ "meta-responses": options }),
    ],
    { META_TEST_KEY: key },
    fetcher,
  );
  if (!bindings.provider) throw new Error("Meta provider was not constructed");

  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: bindings.provider,
      grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
    });
    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const initial = object(result(await rpc(client, "client.runtime.open", {})));
    // File reads require explicit consent; configured grants alone do not supply it.
    await confirmReadConsent(
      stateDirectory,
      workspaceDirectory,
      object(initial["profile"])["id"] as string,
    );
    const profileId = object(initial["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("Meta profile identity was missing");
    expect(initial["nextDestination"]).toMatchObject({
      profileId,
      status: "configured",
      family: "responses",
      model: "meta-model",
    });

    executionOf(initial);
    const terminal = waitForTerminal(client, "meta-profile-turn");
    const frame = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "meta-profile-turn-rpc", {
        sequenceId: "meta-profile-turn",
        payload: { text: "Read notes and attempt a forbidden edit." },
        selectionRevision: initial["selectionRevision"],
      }),
    );
    expect(result(parseRpcEnvelope(frame))).toMatchObject({
      status: "admitted",
      receipt: expect.any(Object),
    });
    expect(await terminal).toMatchObject({
      status: "completed",
      submissionId: "meta-profile-turn",
    });

    expect(requests).toHaveLength(2);
    expect(requests.every(({ url }) => url === "https://api.meta.ai/v1/responses")).toBe(true);
    expect(requests.every(({ headers }) => headers.get("authorization") === `Bearer ${key}`)).toBe(
      true,
    );
    expect(
      requests.map(({ body }) => [
        body["store"],
        body["include"],
        body["reasoning"],
        body["max_output_tokens"],
        body["prompt_cache_retention"],
      ]),
    ).toEqual([
      [false, ["reasoning.encrypted_content"], { effort: "high" }, 2048, "24h"],
      [false, ["reasoning.encrypted_content"], { effort: "high" }, 2048, "24h"],
    ]);
    const secondInput = requests[1]?.body["input"];
    if (!Array.isArray(secondInput)) throw new Error("private Meta continuation omitted its input");
    expect(secondInput.map(object).map((entry) => entry["type"])).toEqual([
      undefined,
      "reasoning",
      "message",
      "function_call",
      "function_call",
      "function_call_output",
      "function_call_output",
    ]);
    expect(secondInput[1]).toMatchObject({
      id: "rs-meta-profile-1",
      summary: [],
      encrypted_content: "opaque-profile-ciphertext",
    });
    expect(secondInput[2]).toMatchObject({ phase: "commentary" });
    expect(secondInput[3]).toMatchObject({ call_id: "meta-profile-read" });
    expect(secondInput[4]).toMatchObject({ call_id: "meta-profile-edit" });
    expect(JSON.parse(object(secondInput[5])["output"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: "private notes\n",
    });
    expect(JSON.parse(object(secondInput[6])["output"] as string)).toMatchObject({
      status: "denied",
      reason: "policy",
    });
    expect(readFileSync(file, "utf8")).toBe("private notes\n");

    const current = object(result(await rpc(client, "client.runtime.open", {})));
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "meta-profile-turn",
          payload: { text: "Read notes and attempt a forbidden edit." },
          selectionRevision: current["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted", receipt: expect.any(Object) });
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe("private notes\n");
  } finally {
    await client?.close().catch(() => undefined);
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);
