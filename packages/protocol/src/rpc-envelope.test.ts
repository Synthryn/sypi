import { expect, it, vi } from "vitest";
import {
  dispatchRpcCall,
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  receiveRpcResponse,
  type RpcCallEnvelope,
} from "./rpc-envelope.ts";

function line(json: string): Uint8Array {
  return new TextEncoder().encode(`${json}\n`);
}

it("standard envelopes preserve correlation and notification identity", () => {
  const largeId = "9007199254740993";
  const requestCalls: RpcCallEnvelope[] = [];
  const request = encodeRpcRequest("client.session.submit", largeId, {
    sequenceId: largeId,
    payload: { text: "keep this value" },
  });
  expect(
    dispatchRpcCall(request, (call) => {
      requestCalls.push(call);
      return "accepted";
    }),
  ).toBe("accepted");
  expect(requestCalls[0]).toMatchObject({ kind: "request", id: largeId });

  const pluginId = "plugin:request:9007199254740993";
  const pluginRequest = encodeRpcRequest("plugin.invoke", pluginId, { arguments: ["value"] });
  expect(parseRpcEnvelope(pluginRequest)).toMatchObject({
    kind: "request",
    method: "plugin.invoke",
    id: pluginId,
    params: { arguments: ["value"] },
  });
  expect(
    receiveRpcResponse(
      encodeRpcResponse(pluginId, { result: { invoked: true } }),
      pluginId,
      (response) => response,
    ),
  ).toMatchObject({ kind: "response", id: pluginId, result: { invoked: true } });

  const positional = encodeRpcRequest("client.echo", 42, ["first", "second"]);
  expect(parseRpcEnvelope(positional)).toMatchObject({
    kind: "request",
    id: 42,
    params: ["first", "second"],
  });

  const eventParams = {
    identity: { runtimeId: "runtime:1", historyId: "history:1", sessionId: "session:1" },
    cursor: largeId,
    event: {
      kind: "submission.accepted",
      submissionId: "submission:1",
      disposition: "queued",
      execution: {
        profileId: "profile:1",
        runId: "run:1",
        generation: "generation:1",
        configRevision: "config:1",
      },
    },
  };
  const notification = encodeRpcNotification("runtime.event", eventParams);
  const parsedNotification = parseRpcEnvelope(notification);
  expect(parsedNotification.kind).toBe("notification");
  if (parsedNotification.kind !== "notification") throw new Error("expected notification");
  expect(Object.hasOwn(parsedNotification, "id")).toBe(false);
  expect(parsedNotification.params).toEqual(eventParams);
  expect(encodeRpcNotification(parsedNotification.method, parsedNotification.params)).toEqual(
    notification,
  );

  const notificationCalls: RpcCallEnvelope[] = [];
  expect(
    dispatchRpcCall(notification, (call) => {
      notificationCalls.push(call);
      return "must not become a reply";
    }),
  ).toBeUndefined();
  expect(notificationCalls).toHaveLength(1);
  expect(notificationCalls[0]).toMatchObject({ kind: "notification", method: "runtime.event" });

  const response = encodeRpcResponse(largeId, {
    result: { accepted: true, sequenceId: largeId },
  });
  let receivedCount = 0;
  expect(
    receiveRpcResponse(response, largeId, (value) => {
      receivedCount += 1;
      return value;
    }),
  ).toMatchObject({
    kind: "response",
    id: largeId,
    result: { accepted: true, sequenceId: largeId },
  });
  expect(receivedCount).toBe(1);

  const errorResponse = encodeRpcResponse(largeId, {
    error: { code: -32000, message: "Operation failed", data: { detail: "inert", id: largeId } },
  });
  expect(parseRpcEnvelope(errorResponse)).toMatchObject({
    kind: "response",
    id: largeId,
    error: { code: -32000, message: "Operation failed", data: { detail: "inert", id: largeId } },
  });

  const responseHandler = vi.fn<() => void>();
  const invalidCalls = [
    line('{"jsonrpc":"2.0","method":"safe","met\\u0068od":"other","id":"x"}'),
    line('{"jsonrpc":"2.0","method":"safe","id":"x","grantedCapabilities":[]}'),
    line('{"jsonrpc":"2.0","method":"safe","id":9007199254740993}'),
    line('{"jsonrpc":"2.0","method":"safe","params":"not structured","id":"x"}'),
    line('{"jsonrpc":"2.0","method":"rpc.internal","id":"x"}'),
    line('{"jsonrpc":"1.0","method":"safe","id":"x"}'),
    line('{"jsonrpc":"2.0","method":"safe","id":"x"'),
  ];
  for (const invalid of invalidCalls) {
    expect(() => dispatchRpcCall(invalid, responseHandler)).toThrow(SyntaxError);
  }
  expect(responseHandler).not.toHaveBeenCalled();

  const wrongIdResponse = encodeRpcResponse("request:other", { result: null });
  expect(() => receiveRpcResponse(wrongIdResponse, largeId, responseHandler)).toThrow(
    "JSON-RPC response ID mismatch",
  );
  const bothResultAndError = line(
    '{"jsonrpc":"2.0","id":"request:1","result":true,"error":{"code":-32000,"message":"failed"}}',
  );
  const unknownErrorField = line(
    '{"jsonrpc":"2.0","id":"request:1","error":{"code":-32000,"message":"failed","authority":true}}',
  );
  const fractionalErrorCode = line(
    '{"jsonrpc":"2.0","id":"request:1","error":{"code":-32000.5,"message":"failed"}}',
  );
  for (const invalid of [bothResultAndError, unknownErrorField, fractionalErrorCode]) {
    expect(() => receiveRpcResponse(invalid, "request:1", responseHandler)).toThrow(SyntaxError);
  }
  expect(responseHandler).not.toHaveBeenCalled();

  const parseError = encodeRpcResponse(null, { error: { code: -32700, message: "Parse error" } });
  expect(parseRpcEnvelope(parseError)).toMatchObject({ kind: "parse-error", id: null });
  expect(() => receiveRpcResponse(parseError, largeId, responseHandler)).toThrow(SyntaxError);
  expect(responseHandler).not.toHaveBeenCalled();
});
