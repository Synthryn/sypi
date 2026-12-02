import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

const object = (value: unknown): ControlObject => value as ControlObject;
const sse = (events: readonly ControlObject[]): Response =>
  new Response(
    events.map((e) => `event: ${e["type"] as string}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const completed = (item: ControlObject): ControlObject => ({
  type: "response.completed",
  response_id: "r",
  response: { id: "r", status: "completed", output: [item] },
});
const finalReply = () => {
  const item = {
    type: "message",
    id: "final",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "ok", annotations: [] }],
  };
  return sse([
    { type: "response.output_item.added", output_index: 0, response_id: "r", item },
    { type: "response.output_item.done", response_id: "r", output_index: 0, item },
    completed(item),
  ]);
};
const commandReply = (executable: string) => {
  const args = JSON.stringify({ executable, argv: ["--help"], cwd: ".", why: "check" });
  const item = {
    type: "function_call",
    id: "call-item",
    call_id: "model-command",
    name: "command",
    arguments: args,
  };
  return sse([
    { type: "response.output_item.added", output_index: 0, response_id: "r", item },
    {
      type: "response.function_call_arguments.done",
      response_id: "r",
      output_index: 0,
      item_id: "call-item",
      arguments: args,
    },
    { type: "response.output_item.done", response_id: "r", output_index: 0, item },
    completed(item),
  ]);
};

const exposesCommand = (body: ControlObject) =>
  (body["tools"] as ControlObject[] | undefined)?.some((tool) => tool["name"] === "command");

it("revoking the profile's command grant stops command runs in every session of that profile", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-grants-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const executable = realpathSync(process.execPath);
  const bodies: ControlObject[] = [];
  let askForCommand = false;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      label: "Synthetic",
      credentialReference: "cred",
      modelReference: "ref",
      selection: { accountId: "acct", apiKey: "synthetic-key-0123456789", model: "model" },
      fetcher: async (_url, init) => {
        bodies.push(JSON.parse(init?.body as string) as ControlObject);
        const wants = askForCommand;
        askForCommand = false;
        return wants ? commandReply(executable) : finalReply();
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  let id = 0;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const value = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `grants-${++id}`, params)),
    );
    if (value.kind !== "response" || "error" in value) throw new Error(JSON.stringify(value));
    return object(value.result);
  };
  let pendingApprovals = 0;
  const stopListening = client.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
      return;
    pendingApprovals += 1;
    const value = object(notice.params);
    void rpc("client.command.approval.decide", {
      target: {
        approvalId: value["approvalId"],
        callId: value["callId"],
        execution: value["execution"],
        binding: object(value["bindings"])["decision"],
      },
      decision: "deny",
    }).catch(() => undefined);
  });
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const rows = (await rpc("client.queue.snapshot"))["rows"] as ControlObject[];
      if (rows.every((r) => ["completed", "failed", "cancelled"].includes(r["state"] as string)))
        return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("the queue did not settle");
  };
  /** Sends one message in the open session; returns the provider request it produced first. */
  let sequence = 0;
  const say = async (snapshot: ControlObject, command: boolean) => {
    const start = bodies.length;
    askForCommand = command;
    await rpc("client.session.submit", {
      sequenceId: `seq-${++sequence}`,
      payload: { text: "go" },
      selectionRevision: snapshot["selectionRevision"],
    });
    await settle();
    return bodies.slice(start);
  };
  try {
    const first = await rpc("client.runtime.open");
    const profileId = object(first["profile"])["id"] as string;
    const s1 = object(first["session"])["id"] as string;
    const second = await rpc("client.session.create", { profileId });
    const s2 = object(second["session"])["id"] as string;
    expect(s2).not.toBe(s1);

    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      const service = createGrantService({
        store: journal.grants,
        workspaceId: realpathSync(workspaceDirectory),
        notify: () => {},
      });
      const target = { fixture: "command-authority" };
      const displayed = await service.offers({
        approvalId: "seed-command",
        target,
        execution: { profileId, runId: "seed", generation: "1", configRevision: "seed" },
        selectors: [
          {
            family: "command",
            mode: "exact",
            executable,
            cwd: { kind: "exact", path: "." },
            argv: ["--help"],
            environmentDigest: "sha256:" + "0".repeat(64),
          },
        ],
      });
      await service.decide(
        "seed-command",
        target,
        {
          decision: "always-workspace",
          offerId: displayed.defaultOfferId,
          expectedEpoch: displayed.epoch,
          revision: displayed.revision,
          highRiskConfirmed: true,
        },
        () => true,
      );
    } finally {
      await journal.close();
    }

    // Control: with the grant in place, both sessions are offered the command tool and asked first.
    for (const sessionId of [s2, s1]) {
      const opened = await rpc("client.session.open", { sessionId });
      const asked = pendingApprovals;
      const [firstRequest] = await say(opened, true);
      expect(exposesCommand(firstRequest as ControlObject), sessionId).toBe(true);
      expect(pendingApprovals, sessionId).toBe(asked + 1);
    }

    const listed = await peer.listProfileGrants(profileId);
    const grant = listed.grants.find((item) => item.selector.family === "command");
    if (!grant) throw new Error("persistent command grant missing");
    await peer.revokeProfileGrant(listed, grant);

    for (const sessionId of [s1, s2]) {
      const opened = await rpc("client.session.open", { sessionId });
      const asked = pendingApprovals;
      const requests = await say(opened, true);
      expect(exposesCommand(requests[0] as ControlObject), sessionId).toBeFalsy();
      expect(pendingApprovals, sessionId).toBe(asked); // refused without asking
      const output = JSON.stringify(requests.at(-1));
      expect(output, sessionId).toContain("model-command");
      expect(output, sessionId).toMatch(/denied/);
    }
  } finally {
    stopListening();
    await client.close();
    await application.waitForActiveDispatches();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
