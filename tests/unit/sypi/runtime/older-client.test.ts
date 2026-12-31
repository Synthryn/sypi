import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  createPrivateStreamReader,
  INTERFACE_CLIENT_PREFIX,
  NAMES_SESSION,
} from "../../../../packages/protocol/src/private-stream.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { cleanup, root, state, theirRuntime, workspace } from "./connect-only-fixture.ts";
import { relay } from "./reconnect-fixture.ts";

// A window keeps the SyPi it was started with, while the runtime may be a newer one after a restart.

/** Windows whose client does not say that it names its session, as before that was known. */
async function olderClients() {
  const theirs = await theirRuntime();
  const { app } = theirs;
  const line = await relay(join(state, `older-${randomUUID().slice(0, 8)}.sock`), app.socketPath);
  line.lacks(NAMES_SESSION);
  const window = async (id: string, socketPath = line.path) => {
    const connection: PrivateLocalConnection = await connectPrivateLocalService({
      socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: id,
    });
    cleanup.push(() => connection.close());
    const peer = createRemoteProfilePeer(connection);
    const request = async (method: string, params: ControlObject) => {
      const reply = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, randomUUID(), params)),
      );
      if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
      return reply.result as ControlObject;
    };
    /** Sends `text` in a new session and waits for the end of its turn. */
    const ask = async (text: string, privately = false) => {
      const { profile } = (await peer.openWorkspace(workspace)).runtime;
      await request("client.window.policy.set", { privateSessions: privately });
      const { runtime } = await peer.createSession(profile.id);
      const sent = { sequenceId: randomUUID(), payload: { text } };
      const { selectionRevision = null } = runtime;
      expect(await request("client.session.submit", { ...sent, selectionRevision })).toMatchObject({
        status: "admitted",
      });
      await eventually(async () => {
        const rows = (await request("client.queue.snapshot", {}))["rows"] as ControlObject[];
        expect(rows.find((row) => row["text"] === text)).toMatchObject({ state: "completed" });
      });
    };
    return { peer, ask, close: () => connection.close() };
  };
  return { ...theirs, window, current: (id: string) => window(id, app.socketPath) };
}

/** For each session a client lists, whether it is marked private. */
async function listed({
  peer,
}: Awaited<ReturnType<Awaited<ReturnType<typeof olderClients>>["window"]>>) {
  await peer.openWorkspace(workspace);
  const page = await peer.pageSessionCatalog?.(DEFAULT_SESSION_CATALOG_QUERY);
  return page?.sessions.map((row) => row.private === true).toSorted();
}

const windowId = () => `${INTERFACE_CLIENT_PREFIX}${randomUUID()}`;

it("an older window that comes back to its folder is told to restart SyPi", async () => {
  const { window, current } = await olderClients();
  const id = windowId();
  const first = await window(id);
  await first.peer.openWorkspace(workspace);
  await first.close();
  const back = await window(id);
  await expect(back.peer.openWorkspace(workspace)).rejects.toThrow("restart SyPi");
  // Another folder, another window and a current client are not affected.
  const elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere);
  await expect((await window(id)).peer.openWorkspace(elsewhere)).resolves.toBeDefined();
  await expect((await window(windowId())).peer.openWorkspace(workspace)).resolves.toBeDefined();
  await expect((await current(id)).peer.openWorkspace(workspace)).resolves.toBeDefined();
});

it("an older window is recognised after the runtime restarted too, by what it sent", async () => {
  const { app, window } = await olderClients();
  const id = windowId();
  await (await window(id)).ask("a question");
  await app.stopActiveWork();
  await app.close();
  const next = await olderClients();
  await expect((await next.window(id)).peer.openWorkspace(workspace)).rejects.toThrow(
    "restart SyPi",
  );
});

it("an older client's session list leaves private sessions out, as it cannot read the mark", async () => {
  const { window, current } = await olderClients();
  await (await current(windowId())).ask("an ordinary question");
  const hidden = await current(windowId());
  await hidden.ask("a secret", true);
  await hidden.close();
  expect(await listed(await current(windowId()))).toEqual([false, true]);
  expect(await listed(await window(windowId()))).toEqual([false]);
});

it("the first alpha cannot sign in, so it is never put in another window's session", async () => {
  const { app } = await theirRuntime();
  const socket = connect(app.socketPath);
  cleanup.push(() => void socket.destroy());
  await once(socket, "connect");
  const replies: unknown[] = [];
  const reader = createPrivateStreamReader((frame) => void replies.push(parseRpcEnvelope(frame)));
  socket.on("data", (data) => void reader.push(data as Buffer));
  const token = readFileSync(app.credentialPaths.user, "utf8").trim();
  socket.write(
    encodeRpcRequest("runtime.private.authenticate", "auth", {
      token,
      clientInstanceId: windowId(),
    }),
  );
  await eventually(() => expect(replies).toHaveLength(1));
  // It refuses a reply that holds more than `authenticated`.
  const { result } = replies[0] as { result: object };
  expect(Object.keys(result).length).toBeGreaterThan(1);
});
