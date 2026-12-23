import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application/types.ts";

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
let nextId = 0;
async function rpc(connection: PrivateLocalConnection, method: string, params: ControlObject) {
  const reply = parseRpcEnvelope(
    await connection.sendFrame(encodeRpcRequest(method, `dirs-approval-${++nextId}`, params)),
  );
  if (reply.kind !== "response" || "error" in reply)
    throw new Error(`request failed: ${JSON.stringify(reply)}`);
  return object(reply.result);
}
const event = (type: string, fields: ControlObject) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

/** One streamed reply: a `read` call of `path` first, then the closing text once a result came back. */
function scripted(callIndex: number, path: string): Response {
  const id = `added-${callIndex}`;
  const itemId = `${id}-item`;
  const args = JSON.stringify({ path });
  const call = {
    id: itemId,
    type: "function_call",
    call_id: `read-${callIndex}`,
    name: "read",
    arguments: args,
  };
  const done = {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: "Done." }],
  };
  const body =
    callIndex % 2 === 1
      ? event("response.output_item.added", {
          response_id: id,
          output_index: 0,
          item: { ...call, arguments: "" },
        }) +
        event("response.function_call_arguments.delta", {
          response_id: id,
          output_index: 0,
          item_id: itemId,
          delta: args,
        }) +
        event("response.function_call_arguments.done", {
          response_id: id,
          output_index: 0,
          item_id: itemId,
          arguments: args,
        }) +
        event("response.output_item.done", { response_id: id, output_index: 0, item: call }) +
        event("response.completed", {
          response_id: id,
          response: { id, status: "completed", output: [call] },
        })
      : event("response.output_item.added", {
          response_id: id,
          output_index: 0,
          item: { id: itemId, type: "message", role: "assistant", content: [] },
        }) +
        event("response.output_text.delta", {
          response_id: id,
          output_index: 0,
          content_index: 0,
          item_id: itemId,
          delta: "Done.",
        }) +
        event("response.output_item.done", { response_id: id, output_index: 0, item: done }) +
        event("response.completed", {
          response_id: id,
          response: { id, status: "completed", output: [done] },
        });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

it("a read in an added root asks, names its root, offers no lasting consent and then reads; outside every root it is refused", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-approval-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const added = join(directory, "added");
  const outside = join(directory, "outside");
  for (const folder of [workspaceDirectory, added, outside]) mkdirSync(folder);
  mkdirSync(stateDirectory, { mode: 0o700 });
  writeFileSync(join(added, "a.txt"), "text from the added root\n");
  writeFileSync(join(outside, "secret.txt"), "outside secret\n");
  symlinkSync(join(outside, "secret.txt"), join(added, "leak.txt"));
  const paths = [join(added, "a.txt"), join(outside, "secret.txt"), join(added, "leak.txt")];
  const results: unknown[] = [];
  let calls = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [{ id: "root", directory: ".", operations: ["read", "edit", "write"] }],
    provider: {
      kind: "responses",
      label: "Added roots",
      credentialReference: "credential",
      modelReference: "model-reference",
      selection: { accountId: "account", apiKey: "dummy-key", model: "model" },
      toolDescriptions: { read: "Read a file." },
      fetcher: (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("provider request body is not text");
        const input = object(JSON.parse(init.body))["input"];
        for (const item of Array.isArray(input) ? input : [])
          if (object(item)["type"] === "function_call_output") results.push(object(item)["output"]);
        calls += 1;
        return Promise.resolve(
          scripted(calls, paths[Math.floor((calls - 1) / 2)] ?? paths[0] ?? ""),
        );
      },
    },
  });
  const user = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(user);
    await rpc(user, "client.runtime.open", {});
    await expect(peer.workspaceDirectories("add", added)).resolves.toEqual({
      ok: true,
      directories: [added],
      warnings: [],
    });
    const opened = await rpc(user, "client.runtime.open", {});
    const approvals: PrivateRuntimeApproval[] = [];
    const finished: ((status: unknown) => void)[] = [];
    user.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification") return;
      if (envelope.method === "runtime.approval.pending")
        approvals.push(envelope.params as unknown as PrivateRuntimeApproval);
      if (envelope.method === "runtime.session.terminal")
        finished.shift()?.(object(envelope.params)["status"]);
    });
    const run = (text: string) =>
      new Promise<unknown>((resolve) => {
        finished.push(resolve);
        void rpc(user, "client.session.submit", {
          sequenceId: text,
          payload: { text },
          selectionRevision: opened["selectionRevision"],
        });
      });

    const first = run("read-added");
    await eventually(() => expect(approvals.length).toBe(1));
    const approval = approvals[0];
    if (approval === undefined) throw new Error("no approval");
    expect(approval.resourcePath).toBe(join(added, "a.txt"));
    expect(approval.path).toBe("a.txt");
    const displayed = await peer.getApprovalOffers(approval);
    expect(displayed.persistentUnavailableReason).toMatch(/added directories/);
    await peer.decideApproval(approval, "allow-once");
    await expect(first).resolves.toBe("completed");
    expect(JSON.stringify(results)).toContain("text from the added root");

    // Outside every root the model is told the path is not covered; through a link that leaves the
    // added root the call is refused as in the workspace, ending that run. Nothing is read either way.
    results.length = 0;
    await expect(run("read-outside")).resolves.toBe("completed");
    expect(JSON.stringify(results)).toContain("denied");
    await expect(run("read-link")).resolves.toBe("failed");
    expect(approvals).toHaveLength(1);
    expect(JSON.stringify(results)).not.toContain("outside secret");
  } finally {
    await user.close();
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
