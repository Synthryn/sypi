import { version } from "../../../../packages/runtime/src/package-version.ts";
import { expect, it, vi } from "vitest";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcId,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  initializeCurrentMcp,
  type CurrentMcpTransport,
} from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function pendingTransport() {
  const requestSent = deferred<Uint8Array>();
  const receiveEntered = deferred<void>();
  const response = deferred<Uint8Array>();
  const sent: Uint8Array[] = [];
  let closeCount = 0;
  const transport: CurrentMcpTransport = {
    send(frame) {
      sent.push(frame);
      if (sent.length === 1) requestSent.resolve(frame);
      return Promise.resolve();
    },
    receive() {
      receiveEntered.resolve();
      return response.promise;
    },
    close() {
      closeCount++;
      response.reject(new Error("transport closed"));
    },
  };
  return {
    transport,
    requestSent,
    receiveEntered,
    response,
    sent,
    closeCount: () => closeCount,
  };
}

it("current MCP initialization gates readiness and cancellation", async () => {
  const serverInfo = { name: "test-server", version: "1.2.3" };
  const capabilities = {
    custom: "preserved",
    experimental: { "test.extension": {} },
    logging: {},
    prompts: {},
    resources: { subscribe: false, listChanged: true },
    tools: { listChanged: true },
    tasks: { list: {}, requests: { tools: { call: {} } } },
  };
  const validResult = {
    protocolVersion: "2025-11-25",
    serverInfo,
    capabilities,
  };

  const requestSent = deferred<Uint8Array>();
  const response = deferred<Uint8Array>();
  const pingResponseSent = deferred<Uint8Array>();
  const responseRead = deferred<void>();
  const initializedSent = deferred<Uint8Array>();
  const initializedAccepted = deferred<void>();
  const sent: Uint8Array[] = [];
  let receivedFrames = 0;
  let closeCount = 0;
  const transport: CurrentMcpTransport = {
    send(frame) {
      sent.push(frame);
      if (sent.length === 1) {
        requestSent.resolve(frame);
        return Promise.resolve();
      }
      if (sent.length === 2) {
        pingResponseSent.resolve(frame);
        return Promise.resolve();
      }
      initializedSent.resolve(frame);
      return initializedAccepted.promise;
    },
    receive() {
      if (receivedFrames++ === 0) return Promise.resolve(encodeRpcRequest("ping", "server-ping"));
      if (receivedFrames === 2) {
        return Promise.resolve(
          encodeRpcNotification("notifications/message", { level: "info", data: "discarded" }),
        );
      }
      responseRead.resolve();
      return response.promise;
    },
    close: () => {
      closeCount++;
    },
  };
  let ready = false;
  const initialization = initializeCurrentMcp(transport, { timeoutMs: 30_000 }).then((result) => {
    ready = true;
    return result;
  });
  const requestFrame = await requestSent.promise;
  const request = parseRpcEnvelope(requestFrame);
  expect(request).toMatchObject({
    kind: "request",
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "SyPi", version: version() },
    },
  });
  if (request.kind !== "request") throw new Error("initialization did not send a request");
  expect(ready).toBe(false);
  expect(sent).toHaveLength(1);
  expect(parseRpcEnvelope(await pingResponseSent.promise)).toMatchObject({
    kind: "response",
    id: "server-ping",
    result: {},
  });
  await responseRead.promise;
  expect(ready).toBe(false);
  expect(sent).toHaveLength(2);

  response.resolve(encodeRpcResponse(request.id, { result: validResult }));
  const initializedFrame = await initializedSent.promise;
  expect(parseRpcEnvelope(initializedFrame)).toMatchObject({
    kind: "notification",
    method: "notifications/initialized",
  });
  expect(ready).toBe(false);
  initializedAccepted.resolve();
  const initialized = await initialization;
  expect(initialized).toEqual({
    protocolVersion: "2025-11-25",
    serverInfo,
    capabilities,
  });
  expect(ready).toBe(true);
  expect(closeCount).toBe(0);

  const refuse = async (createResponse: (id: RpcId) => Uint8Array, message: string) => {
    const candidate = pendingTransport();
    const pending = initializeCurrentMcp(candidate.transport, { timeoutMs: 30_000 });
    const frame = await candidate.requestSent.promise;
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "request") throw new Error("initialization did not send a request");
    await candidate.receiveEntered.promise;
    candidate.response.resolve(createResponse(envelope.id));
    await expect(pending).rejects.toThrow(message);
    expect(candidate.sent).toHaveLength(1);
    expect(candidate.closeCount()).toBe(1);
  };

  await refuse(
    (id) => encodeRpcResponse(id, { result: { ...validResult, protocolVersion: "1999-01-01" } }),
    "invalid or unsupported initialization result",
  );
  await refuse(
    (id) =>
      encodeRpcResponse(id, {
        result: {
          ...validResult,
          capabilities: { ...capabilities, tools: { listChanged: "yes" } },
        },
      }),
    "invalid or unsupported initialization result",
  );
  await refuse(
    (id) =>
      encodeRpcResponse(id, {
        result: {
          ...validResult,
          capabilities: {
            ...capabilities,
            experimental: { "test.extension": "not an object" },
            tasks: { list: true },
          },
        },
      }),
    "invalid or unsupported initialization result",
  );
  await refuse(
    (id) =>
      encodeRpcResponse(id, {
        result: {
          ...validResult,
          capabilities: { ...capabilities, logging: "invalid", completions: [] },
        },
      }),
    "invalid or unsupported initialization result",
  );
  await refuse(
    (id) => encodeRpcResponse(id, { error: { code: -32000, message: "rejected" } }),
    "MCP initialization failed: rejected",
  );
  await refuse(
    () => encodeRpcResponse("stale-response", { result: validResult }),
    "response ID mismatch",
  );

  const unsupportedRequest = pendingTransport();
  const unsupported = initializeCurrentMcp(unsupportedRequest.transport, { timeoutMs: 30_000 });
  await unsupportedRequest.requestSent.promise;
  await unsupportedRequest.receiveEntered.promise;
  unsupportedRequest.response.resolve(
    encodeRpcRequest("tools/call", "unsupported-tool-call", { name: "not-executed" }),
  );
  await expect(unsupported).rejects.toThrow("unsupported request");
  expect(unsupportedRequest.sent).toHaveLength(2);
  const unsupportedReply = unsupportedRequest.sent[1];
  if (!unsupportedReply) throw new Error("unsupported request was not rejected");
  expect(parseRpcEnvelope(unsupportedReply)).toMatchObject({
    kind: "response",
    id: "unsupported-tool-call",
    error: { code: -32601 },
  });
  expect(unsupportedRequest.closeCount()).toBe(1);

  const exhaustedTransport = pendingTransport();
  const exhausted = initializeCurrentMcp(exhaustedTransport.transport, {
    timeoutMs: 30_000,
    maxInitializationFrames: 1,
  });
  await exhaustedTransport.requestSent.promise;
  await exhaustedTransport.receiveEntered.promise;
  exhaustedTransport.response.resolve(
    encodeRpcNotification("notifications/message", { level: "info", data: "discarded" }),
  );
  await expect(exhausted).rejects.toThrow("frame allowance");
  expect(exhaustedTransport.sent).toHaveLength(1);
  expect(exhaustedTransport.closeCount()).toBe(1);

  const failedTransport = pendingTransport();
  const failed = initializeCurrentMcp(failedTransport.transport, { timeoutMs: 30_000 });
  await failedTransport.requestSent.promise;
  await failedTransport.receiveEntered.promise;
  failedTransport.response.reject(new Error("transport disconnected"));
  await expect(failed).rejects.toThrow("transport disconnected");
  expect(failedTransport.closeCount()).toBe(1);

  const cancelledResponse = deferred<Uint8Array>();
  const cancelRequestSent = deferred<Uint8Array>();
  const cancelReceiveEntered = deferred<void>();
  const cancelledFrames: Uint8Array[] = [];
  let cancelCloseCount = 0;
  const cancelController = new AbortController();
  const cancelledTransport: CurrentMcpTransport = {
    send(frame) {
      cancelledFrames.push(frame);
      if (cancelledFrames.length === 1) cancelRequestSent.resolve(frame);
      return Promise.resolve();
    },
    receive() {
      cancelReceiveEntered.resolve();
      return cancelledResponse.promise;
    },
    close() {
      cancelCloseCount++;
      const lateRequestFrame = cancelledFrames[0];
      if (!lateRequestFrame) return;
      const requestEnvelope = parseRpcEnvelope(lateRequestFrame);
      if (requestEnvelope.kind === "request") {
        cancelledResponse.resolve(encodeRpcResponse(requestEnvelope.id, { result: validResult }));
      }
    },
  };
  const cancelled = initializeCurrentMcp(cancelledTransport, {
    signal: cancelController.signal,
    timeoutMs: 30_000,
  });
  await cancelRequestSent.promise;
  await cancelReceiveEntered.promise;
  cancelController.abort();
  await expect(cancelled).rejects.toThrow("aborted");
  expect(cancelledFrames).toHaveLength(1);
  expect(cancelCloseCount).toBe(1);

  vi.useFakeTimers();
  try {
    const timedTransport = pendingTransport();
    const timed = initializeCurrentMcp(timedTransport.transport, { timeoutMs: 25 });
    await timedTransport.requestSent.promise;
    await timedTransport.receiveEntered.promise;
    const timedFailure = (async () => {
      await expect(timed).rejects.toThrow("timed out");
    })();
    await vi.advanceTimersByTimeAsync(25);
    await timedFailure;
    expect(timedTransport.closeCount()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});
