import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { parseMcpApprovalPending } from "../../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { revisionPeer } from "../../../fixtures/mcp-revisions.mjs";
import { eventually } from "../../../helpers/eventually.ts";
import { methodOf, profileOf } from "./folder-mcp.fixture.ts";
import { withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";

// A tool call that may or may not have happened is never repeated, and never holds the session.

type Fault = "silent" | "broken" | "exit";

/** A loopback MCP server whose tool calls fail as `fault` says; `calls` counts them. */
async function faultyServer(fault: Fault) {
  const seen = { calls: 0 };
  let response: ServerResponse;
  let id: ControlObject["id"];
  const peer = revisionPeer("2025-11-25", (message: object) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(message));
  });
  const server = createServer((request, reply) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      if (request.method !== "POST") return void reply.writeHead(405).end();
      const message = JSON.parse(body) as ControlObject;
      response = reply;
      id = message["id"];
      if (methodOf(message) === "tools/call") {
        seen.calls += 1;
        if (fault === "exit") return void request.socket.destroy();
        if (fault === "broken") {
          reply.writeHead(200, { "content-type": "application/json" });
          return void reply.end(
            JSON.stringify({ jsonrpc: "2.0", id: `not-${JSON.stringify(id)}` }),
          );
        }
        return undefined;
      }
      if (id === undefined) reply.writeHead(202).end();
      peer(message);
      return undefined;
    });
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("no server address");
  return {
    seen,
    endpoint: `http://127.0.0.1:${address.port}/mcp`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function connect(window: Window, endpoint: string, timeoutSeconds = 1) {
  const profileId = profileOf(window);
  const { revision } = await window.rpc("client.mcp.settings.get", { profileId });
  await window.rpc("client.mcp.settings.set", {
    profileId,
    scope: "project",
    expectedRevision: revision,
    server: {
      id: "faulty",
      name: "Flaky docs",
      enabled: true,
      timeoutSeconds,
      transport: { kind: "remote", url: endpoint },
    },
  });
  await window.rpc("client.mcp.connection.connect", { profileId, serverId: "faulty" });
  Object.assign(window.opened, await window.rpc("client.runtime.open"));
}

/** Runs a call that fails as `fault`, stopping it mid-call when `stop`, then sends the next message. */
async function nextMessage(
  fault: Fault,
  {
    stop = false,
    quit = false,
    reopen = quit,
  }: Partial<Record<"stop" | "quit" | "reopen", boolean>> = {},
) {
  const server = await faultyServer(fault);
  let outcome;
  try {
    await withFolders(async (f: Fixture) => {
      let window = await f.window("window-a", f.folders.a);
      await connect(window, server.endpoint, quit ? 120 : 1);
      window.notices.length = 0;
      const approve = (async () => {
        const approval = await eventually(() => {
          const found = window.notices
            .map((notice) => JSON.parse(notice) as ControlObject)
            .find((notice) => "approvalId" in notice && "binding" in notice);
          expect(found).toBeDefined();
          return found as ControlObject;
        });
        // The prompt names the server; what a grant is bound to stays its connection identity.
        expect(parseMcpApprovalPending(approval)).toMatchObject({
          serverName: "Flaky docs",
          selector: { serverIdentity: expect.not.stringContaining("Flaky") },
        });
        await window.rpc("client.mcp.approval.decide", { approval, decision: "allow-once" });
      })();
      const first = window.run("call:mcp");
      await approve;
      if (stop || quit)
        await eventually(() => {
          if (server.seen.calls !== 1) throw new Error("the call has not reached the server");
        });
      if (stop) {
        const { status: _status, ...running } = (await window.rpc("client.runtime.open"))[
          "activeStop"
        ] as ControlObject;
        await window.rpc("client.session.stop", running);
      }
      let ended: unknown;
      // When the runtime goes while the call is out, its window never hears the run end.
      if (quit) first.catch(() => {});
      else {
        ended = await first;
        // A dropped server changes the tools, so the client reads the selection again.
        Object.assign(window.opened, await window.rpc("client.runtime.open"));
      }
      if (reopen) {
        const { identity } = JSON.parse(window.opened["frame"] as string) as {
          identity: { sessionId: string };
        };
        await f.restart(f.folders.a);
        window = await f.window("window-a", f.folders.a);
        await window.rpc("client.session.open", { sessionId: identity.sessionId });
        Object.assign(window.opened, await window.rpc("client.runtime.open"));
      }
      const asked = f.requests.length;
      const next = await window.run("read:f.txt");
      const told = /outcome( is)? unknown/iu.test(f.requests[asked] ?? "");
      outcome = { ended, next, told, calls: server.seen.calls };
    });
  } finally {
    server.close();
  }
  return outcome;
}

/** The next message is answered, the model hears the outcome is unknown, and nothing runs again. */
const healed = (ended: string | undefined) => ({
  ended,
  next: "completed",
  told: true,
  calls: 1,
});

for (const reopen of [false, true]) {
  const after = reopen ? "after the session is reopened" : "in the same runtime";
  it(`the next message is answered after a call times out, ${after}`, async () => {
    await expect(nextMessage("silent", { reopen })).resolves.toEqual(healed("failed"));
  });
  it(`the next message is answered after a broken reply, ${after}`, async () => {
    await expect(nextMessage("broken", { reopen })).resolves.toEqual(healed("failed"));
  });
  it(`the next message is answered after the server drops mid-call, ${after}`, async () => {
    await expect(nextMessage("exit", { reopen })).resolves.toEqual(healed("failed"));
  });
  it(`the next message is answered after a stop mid-call, ${after}`, async () => {
    await expect(nextMessage("silent", { stop: true, reopen })).resolves.toEqual(healed("stopped"));
  });
}

it("the next message is answered after the runtime quits mid-call", async () => {
  await expect(nextMessage("silent", { quit: true })).resolves.toEqual(healed(undefined));
});
