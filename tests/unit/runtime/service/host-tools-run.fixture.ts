import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { catalogueEntry } from "../../../../packages/runtime/src/mcp/catalogue-validation.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeApplicationOptions } from "../../../../packages/runtime/src/service/application/types.ts";

type Selection = Parameters<NonNullable<PrivateRuntimeApplicationOptions["selectMcpTools"]>>[0];
export type Frame = { method: string; params: ControlObject };

const sse = (type: string, fields: ControlObject): string =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

/** A provider reply: the model calls `name` with `{}`, or says "done". */
export function modelReply(name: string | undefined): Response {
  const id = name ? "call-response" : "final-response";
  const item: ControlObject = name
    ? { id: "call-item", type: "function_call", call_id: "model-call", name, arguments: "{}" }
    : {
        id: "final-item",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "done" }],
      };
  const body = name
    ? sse("response.output_item.added", {
        response_id: id,
        output_index: 0,
        item: { ...item, arguments: "" },
      }) +
      sse("response.function_call_arguments.delta", {
        response_id: id,
        output_index: 0,
        item_id: "call-item",
        delta: "{}",
      }) +
      sse("response.function_call_arguments.done", {
        response_id: id,
        output_index: 0,
        item_id: "call-item",
        arguments: "{}",
      })
    : sse("response.output_item.added", {
        response_id: id,
        output_index: 0,
        item: { id: "final-item", type: "message", role: "assistant", content: [] },
      }) +
      sse("response.output_text.done", {
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: "final-item",
        text: "done",
      });
  return new Response(
    body +
      sse("response.output_item.done", { response_id: id, output_index: 0, item }) +
      sse("response.completed", {
        response_id: id,
        response: { id, status: "completed", output: [item] },
      }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

export const object = (value: unknown): ControlObject => value as ControlObject;

export function frames(connection: PrivateLocalConnection): Frame[] {
  const seen: Frame[] = [];
  connection.onFrame((raw) => {
    const envelope = parseRpcEnvelope(raw);
    if (envelope.kind === "notification")
      seen.push({ method: envelope.method, params: object(envelope.params) });
  });
  return seen;
}

export async function call(
  connection: PrivateLocalConnection,
  method: string,
  params: ControlObject,
) {
  return parseRpcEnvelope(await connection.sendFrame(encodeRpcRequest(method, method, params)));
}

const open = (application: PrivateRuntimeApplication, instance: string) =>
  connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: instance,
  });

/** A running application, a host connection that submits, and a second connection beside it. */
export async function startHost(
  script: (request: number, body: string, signal?: AbortSignal) => Response | Promise<Response>,
  withMcp = true,
) {
  const previousHome = process.env["HOME"];
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-host-tools-"));
  mkdirSync(join(temporary, "home"), { mode: 0o700 });
  process.env["HOME"] = join(temporary, "home");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(workspaceDirectory, { recursive: true, mode: 0o700 });
  const requests: string[] = [];
  const selections: Selection[] = [];
  const options: PrivateRuntimeApplicationOptions = {
    stateDirectory: join(temporary, "state"),
    workspaceDirectory,
    provider: {
      kind: "responses",
      label: "Synthetic",
      credentialReference: "synthetic-credential",
      modelReference: "synthetic-model",
      selection: { accountId: "synthetic-account", apiKey: "synthetic-key", model: "synthetic" },
      fetcher: async (_input, init) => {
        requests.push(typeof init?.body === "string" ? init.body : "");
        return script(requests.length, requests.at(-1) ?? "", init?.signal ?? undefined);
      },
    },
    // An MCP tool the run already has; host tools must arrive beside it.
    ...(withMcp
      ? {
          selectMcpTools: (context: Selection) => {
            selections.push(context);
            const entry = catalogueEntry(
              { name: "lookup", inputSchema: { type: "object" } },
              {
                source: "fixture",
                context: "fixture",
                account: "fixture",
                version: "1",
                generation: 1,
                serverIdentity: "fixture-server",
              },
              { family: "tools", name: "lookup" },
            );
            return [
              {
                alias: "mcp_lookup",
                entry: entry as never,
                execution: context.execution,
                authorizeInvocation: () => true,
                catalogue: {
                  entries: [entry as never],
                  invokeTool: async () => ({ status: "denied" as const }),
                },
              },
            ];
          },
        }
      : {}),
  };
  mkdirSync(options.stateDirectory, { recursive: true, mode: 0o700 });
  const boot = async () => {
    const application: PrivateRuntimeApplication = await startPrivateRuntimeApplication(options);
    const host = await open(application, "host");
    const other = await open(application, "other");
    // Every consent prompt is allowed by the second connection, as a person would.
    other.onFrame((raw) => {
      const envelope = parseRpcEnvelope(raw);
      if (envelope.kind === "notification" && envelope.method === "runtime.mcp.approval.pending")
        void call(other, "client.mcp.approval.decide", {
          approval: object(envelope.params),
          decision: "allow-once",
        });
    });
    return { application, host, other, hostFrames: frames(host), otherFrames: frames(other) };
  };
  const h = {
    ...(await boot()),
    requests,
    selections,
    async submit(text: string) {
      const snapshot = result(await call(h.host, "client.runtime.open", {}));
      return call(h.host, "client.session.submit", {
        sequenceId: `host-tools-${text}`,
        selectionRevision: snapshot["selectionRevision"],
        payload: { text },
      });
    },
    /** Stops the application and starts it again on the same state; every connection is new. */
    async reopen() {
      await h.host.close().catch(() => undefined);
      await h.other.close();
      await h.application.waitForActiveDispatches();
      await h.application.close();
      Object.assign(h, await boot());
    },
    async close() {
      await h.host.close().catch(() => undefined);
      await h.other.close();
      await h.application.close();
      process.env["HOME"] = previousHome;
      rmSync(temporary, { recursive: true, force: true });
    },
  };
  return h;
}

export const result = (reply: Awaited<ReturnType<typeof call>>): ControlObject => {
  if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
  return object(reply.result);
};

export const toolNames = (body: string): string[] =>
  (object(JSON.parse(body))["tools"] as ControlObject[]).map((tool) =>
    JSON.stringify(tool["name"]).slice(1, -1),
  );

export const hostTool = (name: string) => ({
  name,
  description: `The ${name} tool, provided by the host.`,
  parameters: { type: "object", properties: {} },
});
