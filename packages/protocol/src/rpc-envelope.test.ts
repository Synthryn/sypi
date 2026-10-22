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
import {
  MAX_CONTROL_FRAME_BYTES,
  MAX_CONTROL_NESTING,
  type ControlObject,
  type ControlValue,
} from "./session-contract.ts";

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

  const frameSeed = encodeRpcRequest("client.boundary", "boundary", { payload: "" });
  const frameFiller = "x".repeat(MAX_CONTROL_FRAME_BYTES - frameSeed.byteLength);
  const boundaryFrame = encodeRpcRequest("client.boundary", "boundary", {
    payload: frameFiller,
  });
  expect(boundaryFrame.byteLength).toBe(MAX_CONTROL_FRAME_BYTES);
  expect(() =>
    encodeRpcRequest("client.boundary", "boundary", { payload: `${frameFiller}x` }),
  ).toThrow(SyntaxError);

  let allowedDepth: ControlValue = null;
  for (let depth = 0; depth < MAX_CONTROL_NESTING - 2; depth++) allowedDepth = [allowedDepth];
  expect(
    parseRpcEnvelope(encodeRpcRequest("client.depth", "depth", { payload: allowedDepth })).kind,
  ).toBe("request");
  expect(() => encodeRpcRequest("client.depth", "depth", { payload: [allowedDepth] })).toThrow(
    SyntaxError,
  );

  let getterEffects = 0;
  let toJsonEffects = 0;
  let proxyEffects = 0;
  let responseGetterEffects = 0;
  let responseProxyEffects = 0;
  const accessor = Object.defineProperty({}, "value", {
    enumerable: true,
    get() {
      getterEffects++;
      return "must not run";
    },
  }) as ControlObject;
  const hooked = Object.defineProperty({ value: "keep" }, "toJSON", {
    enumerable: true,
    value() {
      toJsonEffects++;
      return { value: "dropped" };
    },
  }) as ControlObject;
  const hidden = Object.defineProperty({ value: "keep" }, "hidden", { value: "dropped" });
  const symbolized = { value: "keep", [Symbol("hidden")]: "dropped" };
  const customPrototype = Object.assign(Object.create({ inherited: "dropped" }), { value: "keep" });
  const sparseArray: ControlValue[] = [];
  sparseArray.length = 1;
  const arrayWithField: ControlValue[] & { label?: ControlValue } = ["keep"];
  Object.defineProperty(arrayWithField, "label", { value: "dropped" });
  const proxied = new Proxy(
    { value: "keep" },
    {
      ownKeys(target) {
        proxyEffects++;
        return Reflect.ownKeys(target);
      },
    },
  ) as ControlObject;
  const accessorResponse = Object.defineProperty({}, "result", {
    enumerable: true,
    get() {
      responseGetterEffects++;
      return "must not run";
    },
  }) as Parameters<typeof encodeRpcResponse>[1];
  const proxiedResponse = new Proxy(
    { result: "keep" },
    {
      ownKeys(target) {
        responseProxyEffects++;
        return Reflect.ownKeys(target);
      },
    },
  ) as Parameters<typeof encodeRpcResponse>[1];
  for (const invalid of [accessor, hooked, hidden, symbolized, customPrototype, proxied]) {
    expect(() => encodeRpcNotification("runtime.event", invalid)).toThrow(SyntaxError);
  }
  expect(() => encodeRpcNotification("runtime.event", sparseArray)).toThrow(SyntaxError);
  expect(() => encodeRpcNotification("runtime.event", arrayWithField)).toThrow(SyntaxError);
  expect(() => encodeRpcResponse("request:1", accessorResponse)).toThrow(SyntaxError);
  expect(() => encodeRpcResponse("request:1", proxiedResponse)).toThrow(SyntaxError);
  expect(getterEffects).toBe(0);
  expect(toJsonEffects).toBe(0);
  expect(proxyEffects).toBe(0);
  expect(responseGetterEffects).toBe(0);
  expect(responseProxyEffects).toBe(0);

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
    summary: 'quote " slash \\ newline\n control\u0001 emoji 😀',
    event: {
      kind: "submission.accepted",
      clientId: "client:1",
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
