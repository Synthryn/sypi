import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPrivateStreamReader } from "../../../../packages/protocol/src/private-stream.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  startPrivateLocalService,
  type PrivateLocalDispatcher,
} from "../../../../packages/runtime/src/service/local-service.ts";

const roots: string[] = [];
const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function start(dispatch: PrivateLocalDispatcher) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-peers-"));
  roots.push(root);
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const service = await startPrivateLocalService({ stateDirectory, workspaceDirectory, dispatch });
  closers.push(() => service.close());
  return service;
}

/** A raw peer that reads only when asked, so it can be slow on purpose. */
async function peer(socketPath: string) {
  const socket = createConnection({ path: socketPath });
  closers.push(() => socket.destroy());
  socket.on("error", () => undefined);
  await once(socket, "connect");
  const received: RpcEnvelope[] = [];
  const reader = createPrivateStreamReader((frame) => {
    received.push(parseRpcEnvelope(frame));
  });
  socket.on("data", (chunk) => void reader.push(chunk as Buffer));
  return { socket, received };
}

async function signIn(socket: Socket, tokenPath: string): Promise<void> {
  const token = readFileSync(tokenPath, "utf8").trim();
  socket.write(
    encodeRpcRequest("runtime.private.authenticate", "auth", {
      token,
      clientInstanceId: "peer",
      somethingNewer: true,
    }),
  );
}

const until = (check: () => boolean) => eventually(() => expect(check()).toBe(true));

it("keeps a peer that stopped reading, and hands it the newest progress and the end", async () => {
  const sent: boolean[] = [];
  const service = await start(async (frame, _principal, sendFrame) => {
    const call = parseRpcEnvelope(frame);
    if (call.kind !== "request") return undefined;
    // 80 MB of cumulative progress, far past what one connection may queue.
    for (let step = 1; step <= 2_000; step++) {
      sent.push(
        sendFrame(
          encodeRpcNotification("runtime.session.progress", {
            submissionId: "turn",
            step,
            text: "x".repeat(40_000),
          }),
        ),
      );
    }
    sent.push(sendFrame(encodeRpcNotification("runtime.session.usage", { submissionId: "turn" })));
    return encodeRpcResponse(call.id, { result: { done: true } });
  });
  const { socket, received } = await peer(service.socketPath);
  await signIn(socket, service.credentialPaths.user);
  await until(() => received.length === 1);
  socket.pause();
  socket.write(encodeRpcRequest("client.turn", "turn-1", {}));
  await until(() => sent.length === 2_001);
  socket.resume();
  await until(() => received.some((frame) => frame.kind === "response" && frame.id === "turn-1"));

  expect(sent).toHaveLength(2_001);
  expect(sent.every(Boolean)).toBe(true);
  const steps = received.flatMap((frame) =>
    frame.kind === "notification" && frame.method === "runtime.session.progress"
      ? [(frame.params as { step: number }).step]
      : [],
  );
  expect(steps.length).toBeLessThan(100);
  expect(steps.at(-1)).toBe(2_000);
  expect(socket.destroyed).toBe(false);
});

it("keeps a slow peer whose queued progress leaves no room for the end of a long reply", async () => {
  const sent: boolean[] = [];
  const service = await start(async (frame, _principal, sendFrame) => {
    const call = parseRpcEnvelope(frame);
    if (call.kind !== "request") return undefined;
    // A short frame still queued, then a reply near the frame limit, then its large end.
    for (const [method, length] of [
      ["runtime.session.progress", 60_000],
      ["runtime.session.progress", 1_000_000],
      ["runtime.session.usage", 1],
      ["runtime.session.terminal", 300_000],
    ] as const) {
      const params = { submissionId: "turn", text: "x".repeat(length) };
      sent.push(sendFrame(encodeRpcNotification(method, params)));
    }
    return encodeRpcResponse(call.id, { result: { done: true } });
  });
  const { socket, received } = await peer(service.socketPath);
  await signIn(socket, service.credentialPaths.user);
  await until(() => received.length === 1);
  socket.pause();
  socket.write(encodeRpcRequest("client.turn", "turn-1", {}));
  await until(() => sent.length === 4);
  socket.resume();
  await until(() => received.some((frame) => frame.kind === "response" && frame.id === "turn-1"));

  expect(sent).toEqual([true, true, true, true]);
  expect(received).toContainEqual(expect.objectContaining({ method: "runtime.session.terminal" }));
});

it.each([
  ["not json\n", -32700],
  ['{"hello":1}\n', -32600],
])("answers bad input %j with a code before closing", async (input, code) => {
  const service = await start(async () => undefined);
  const { socket, received } = await peer(service.socketPath);
  const closed = once(socket, "close");
  socket.write(input);
  await closed;
  expect(received).toMatchObject([{ error: { code } }]);
});

it("drops silent connections and never lets them lock out a client that speaks", async () => {
  const service = await start(async () => undefined);
  const idle = await Promise.all(
    Array.from({ length: 100 }, async () => (await peer(service.socketPath)).socket),
  );
  await until(() => idle.filter((socket) => socket.closed).length >= 36);
  const { socket, received } = await peer(service.socketPath);
  await signIn(socket, service.credentialPaths.user);
  await until(() => received.length === 1);
  expect(received[0]).toMatchObject({ result: { authenticated: true, protocol: 1 } });
  await until(() => idle.every((other) => other.closed));
  expect(socket.destroyed).toBe(false);
});

it("names both versions when the runtime speaks another protocol", async () => {
  const service = await start(async () => undefined);
  const { socketPath, credentialPaths } = service;
  await service.close();
  closers.pop();
  rmSync(socketPath, { force: true });
  writeFileSync(credentialPaths.user, `${"a".repeat(43)}\n`, { mode: 0o600 });
  const newer = createServer((socket) => {
    socket.once("data", () =>
      socket.write(
        encodeRpcResponse("private-auth", {
          result: { authenticated: true, protocol: 2, build: "next" },
        }),
      ),
    );
  });
  closers.push(() => newer.close());
  await new Promise<void>((resolve) => newer.listen(socketPath, resolve));
  chmodSync(socketPath, 0o600);
  await expect(
    connectPrivateLocalService({ socketPath, credentialPath: credentialPaths.user }),
  ).rejects.toThrow(/protocol 2 \(build next\).*protocol 1/u);
});
