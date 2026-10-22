import { types as runtimeTypes } from "node:util";
import {
  dispatchControlFrame,
  MAX_CONTROL_FRAME_BYTES,
  MAX_CONTROL_NESTING,
  parseControlValue,
  type ControlObject,
  type ControlValue,
} from "./session-contract.ts";

export type RpcId = string | number;
export type RpcParams = ControlObject | readonly ControlValue[];

export interface RpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: ControlValue;
}

export type RpcCallEnvelope =
  | {
      readonly kind: "request";
      readonly jsonrpc: "2.0";
      readonly method: string;
      readonly id: RpcId;
      readonly params?: RpcParams;
    }
  | {
      readonly kind: "notification";
      readonly jsonrpc: "2.0";
      readonly method: string;
      readonly params?: RpcParams;
    };

export type RpcResponseEnvelope =
  | {
      readonly kind: "response";
      readonly jsonrpc: "2.0";
      readonly id: RpcId;
      readonly result: ControlValue;
    }
  | {
      readonly kind: "response";
      readonly jsonrpc: "2.0";
      readonly id: RpcId;
      readonly error: RpcErrorObject;
    }
  | {
      readonly kind: "parse-error";
      readonly jsonrpc: "2.0";
      readonly id: null;
      readonly error: RpcErrorObject;
    }
  | {
      readonly kind: "unknown-id-error";
      readonly jsonrpc: "2.0";
      readonly id: null;
      readonly error: RpcErrorObject;
    };

export type RpcEnvelope = RpcCallEnvelope | RpcResponseEnvelope;

type RpcResponseBody =
  | { readonly result: ControlValue; readonly error?: never }
  | { readonly error: RpcErrorObject; readonly result?: never };

function invalidEnvelope(): never {
  throw new SyntaxError("invalid JSON-RPC envelope");
}

function addBytes(current: number, addition: number, limit: number): number {
  const total = current + addition;
  if (addition < 0 || total > limit) return invalidEnvelope();
  return total;
}

function jsonStringByteLength(value: string, limit: number): number {
  let bytes = 2;
  if (bytes > limit) return invalidEnvelope();
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return invalidEnvelope();
      index++;
      bytes = addBytes(bytes, 4, limit);
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return invalidEnvelope();
    } else if (
      unit === 0x22 ||
      unit === 0x5c ||
      unit === 0x08 ||
      unit === 0x09 ||
      unit === 0x0a ||
      unit === 0x0c ||
      unit === 0x0d
    ) {
      bytes = addBytes(bytes, 2, limit);
    } else if (unit < 0x20) {
      bytes = addBytes(bytes, 6, limit);
    } else if (unit < 0x80) {
      bytes = addBytes(bytes, 1, limit);
    } else if (unit < 0x800) {
      bytes = addBytes(bytes, 2, limit);
    } else {
      bytes = addBytes(bytes, 3, limit);
    }
  }
  return bytes;
}

function dataObjectKeys(value: object, limit: number): readonly string[] {
  // Proxies can execute traps during reflection; rejecting them is not a sandbox for in-process code.
  if (runtimeTypes.isProxy(value)) return invalidEnvelope();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return invalidEnvelope();
  if (Object.hasOwn(Object.prototype, "toJSON")) return invalidEnvelope();
  const keys = Reflect.ownKeys(value);
  if (keys.length > Math.floor(limit / 4)) return invalidEnvelope();
  for (const key of keys) {
    if (typeof key !== "string") return invalidEnvelope();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      return invalidEnvelope();
    }
  }
  return keys as string[];
}

interface JsonArrayInfo {
  readonly length: number;
}

function arrayInfo(value: readonly unknown[], limit: number): JsonArrayInfo {
  const array = value as object;
  if (
    runtimeTypes.isProxy(array) ||
    Object.getPrototypeOf(array) !== Array.prototype ||
    Object.hasOwn(Object.prototype, "toJSON") ||
    Object.hasOwn(Array.prototype, "toJSON")
  ) {
    return invalidEnvelope();
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(array, "length");
  const length = lengthDescriptor?.value;
  if (
    !lengthDescriptor ||
    !Object.hasOwn(lengthDescriptor, "value") ||
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > MAX_CONTROL_FRAME_BYTES
  ) {
    return invalidEnvelope();
  }
  if ((length === 0 ? 2 : length * 2 + 1) > limit) return invalidEnvelope();

  const keys = Reflect.ownKeys(array);
  if (keys.length !== length + 1) return invalidEnvelope();
  const maximumIndexDigits = String(Math.max(0, length - 1)).length;
  for (const key of keys) {
    if (key === "length") continue;
    if (
      typeof key !== "string" ||
      key.length > maximumIndexDigits ||
      !/^(?:0|[1-9]\d*)$/u.test(key)
    ) {
      return invalidEnvelope();
    }
    const index = Number(key);
    const descriptor = Object.getOwnPropertyDescriptor(array, key);
    if (
      !Number.isSafeInteger(index) ||
      index >= length ||
      String(index) !== key ||
      !descriptor ||
      !Object.hasOwn(descriptor, "value")
    ) {
      return invalidEnvelope();
    }
  }
  return { length };
}

function measureJsonValue(value: unknown, depth: number, limit: number): number {
  if (value === null) return addBytes(0, 4, limit);
  if (typeof value === "string") return jsonStringByteLength(value, limit);
  if (typeof value === "boolean") return addBytes(0, value ? 4 : 5, limit);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      return invalidEnvelope();
    }
    const encoded = JSON.stringify(value);
    return encoded === undefined ? invalidEnvelope() : addBytes(0, encoded.length, limit);
  }
  if (typeof value !== "object" || runtimeTypes.isProxy(value)) return invalidEnvelope();
  if (depth >= MAX_CONTROL_NESTING) return invalidEnvelope();

  if (Array.isArray(value)) {
    const { length } = arrayInfo(value, limit);
    let bytes = addBytes(0, 2, limit);
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalidEnvelope();
      if (index > 0) bytes = addBytes(bytes, 1, limit);
      bytes = addBytes(bytes, measureJsonValue(descriptor.value, depth + 1, limit - bytes), limit);
    }
    return addBytes(bytes, 0, limit);
  }

  const keys = dataObjectKeys(value, limit);
  let bytes = addBytes(0, 2, limit);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === undefined) return invalidEnvelope();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      return invalidEnvelope();
    }
    if (index > 0) bytes = addBytes(bytes, 1, limit);
    bytes = addBytes(bytes, jsonStringByteLength(key, limit - bytes), limit);
    bytes = addBytes(bytes, 1, limit);
    bytes = addBytes(bytes, measureJsonValue(descriptor.value, depth + 1, limit - bytes), limit);
  }
  return addBytes(bytes, 0, limit);
}

function encodeBoundedJsonFrame(value: ControlValue): Uint8Array {
  const jsonBytes = measureJsonValue(value, 0, MAX_CONTROL_FRAME_BYTES - 1);
  const json = JSON.stringify(value);
  if (json === undefined) return invalidEnvelope();
  const frame = new TextEncoder().encode(`${json}\n`);
  if (frame.byteLength !== jsonBytes + 1 || frame.byteLength > MAX_CONTROL_FRAME_BYTES) {
    return invalidEnvelope();
  }
  return frame;
}

function asObject(value: ControlValue): ControlObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as ControlObject;
}

function hasOnlyKeys(value: ControlObject, allowed: readonly string[]): boolean {
  return Reflect.ownKeys(value).every((key) => typeof key === "string" && allowed.includes(key));
}

function hasRequiredKeys(value: ControlObject, required: readonly string[]): boolean {
  return required.every((key) => Object.hasOwn(value, key));
}

function isRpcId(value: ControlValue | undefined): value is RpcId {
  return (
    typeof value === "string" ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value)))
  );
}

function isRpcParams(value: ControlValue | undefined): value is RpcParams {
  return value !== undefined && value !== null && typeof value === "object";
}

function errorObject(value: ControlValue | undefined): RpcErrorObject | undefined {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const fields = value as ControlObject;
  if (
    !hasOnlyKeys(fields, ["code", "message", "data"]) ||
    !hasRequiredKeys(fields, ["code", "message"])
  ) {
    return undefined;
  }
  const code = fields["code"];
  const message = fields["message"];
  if (typeof code !== "number" || !Number.isSafeInteger(code) || typeof message !== "string") {
    return undefined;
  }
  if (!Object.hasOwn(fields, "data")) return { code, message };
  const data = fields["data"];
  return data === undefined ? undefined : { code, message, data };
}

function readEnvelope(value: ControlValue): RpcEnvelope {
  const root = asObject(value);
  if (!root || root["jsonrpc"] !== "2.0") return invalidEnvelope();

  if (Object.hasOwn(root, "method")) {
    if (
      !hasOnlyKeys(root, ["jsonrpc", "method", "params", "id"]) ||
      !hasRequiredKeys(root, ["jsonrpc", "method"])
    ) {
      return invalidEnvelope();
    }
    const method = root["method"];
    const hasParams = Object.hasOwn(root, "params");
    if (typeof method !== "string" || method.startsWith("rpc.")) return invalidEnvelope();

    let params: RpcParams | undefined;
    if (hasParams) {
      const paramsValue = root["params"];
      if (!isRpcParams(paramsValue)) return invalidEnvelope();
      params = paramsValue;
    }

    if (Object.hasOwn(root, "id")) {
      const id = root["id"];
      if (!isRpcId(id)) return invalidEnvelope();
      return {
        kind: "request",
        jsonrpc: "2.0",
        method,
        id,
        ...(params === undefined ? {} : { params }),
      };
    }
    return {
      kind: "notification",
      jsonrpc: "2.0",
      method,
      ...(params === undefined ? {} : { params }),
    };
  }

  if (
    !hasOnlyKeys(root, ["jsonrpc", "id", "result", "error"]) ||
    !hasRequiredKeys(root, ["jsonrpc", "id"])
  ) {
    return invalidEnvelope();
  }
  const hasResult = Object.hasOwn(root, "result");
  const hasError = Object.hasOwn(root, "error");
  if (hasResult === hasError) return invalidEnvelope();

  const id = root["id"];
  if (id === null) {
    if (hasResult) return invalidEnvelope();
    const error = errorObject(root["error"]);
    if (!error) return invalidEnvelope();
    return {
      kind: error.code === -32700 ? "parse-error" : "unknown-id-error",
      jsonrpc: "2.0",
      id: null,
      error,
    };
  }
  if (!isRpcId(id)) return invalidEnvelope();
  if (hasResult) {
    const result = root["result"];
    if (result === undefined) return invalidEnvelope();
    return { kind: "response", jsonrpc: "2.0", id, result };
  }
  const error = errorObject(root["error"]);
  if (!error) return invalidEnvelope();
  return { kind: "response", jsonrpc: "2.0", id, error };
}

/** Parse one bounded JSON-RPC envelope; method-specific meaning stays with its owner. */
export function parseRpcEnvelope(frame: Uint8Array): RpcEnvelope {
  return readEnvelope(parseControlValue(frame));
}

function encodeEnvelope(value: ControlObject): Uint8Array {
  const frame = encodeBoundedJsonFrame(value);
  // The bounded encoder already validates every JSON value; do not parse our own bytes again.
  readEnvelope(value);
  return frame;
}

function validMethod(method: string): void {
  if (typeof method !== "string" || method.startsWith("rpc.")) return invalidEnvelope();
}

/** Encode a request with an explicit correlation ID. */
export function encodeRpcRequest(method: string, id: RpcId, params?: RpcParams): Uint8Array {
  validMethod(method);
  if (!isRpcId(id) || (params !== undefined && !isRpcParams(params))) return invalidEnvelope();
  return encodeEnvelope({
    jsonrpc: "2.0",
    method,
    id,
    ...(params === undefined ? {} : { params }),
  });
}

/** Encode a notification; the returned frame has no ID and cannot produce a response value. */
export function encodeRpcNotification(method: string, params?: RpcParams): Uint8Array {
  validMethod(method);
  if (params !== undefined && !isRpcParams(params)) return invalidEnvelope();
  return encodeEnvelope({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
}

/** Encode either a correlated result/error or an explicit unknown-ID error response. */
export function encodeRpcResponse(id: RpcId | null, body: RpcResponseBody): Uint8Array {
  if (
    body === null ||
    typeof body !== "object" ||
    runtimeTypes.isProxy(body) ||
    Array.isArray(body)
  ) {
    return invalidEnvelope();
  }
  measureJsonValue(body, 0, MAX_CONTROL_FRAME_BYTES - 1);
  const response = body as ControlObject;
  const hasResult = Object.hasOwn(response, "result");
  const hasError = Object.hasOwn(response, "error");
  if (
    hasResult === hasError ||
    !hasOnlyKeys(response, ["result", "error"]) ||
    (id !== null && !isRpcId(id)) ||
    (id === null && hasResult)
  ) {
    return invalidEnvelope();
  }
  const common = { jsonrpc: "2.0" as const, id };
  if (hasResult) {
    const result = response["result"];
    if (result === undefined) return invalidEnvelope();
    return encodeEnvelope({ ...common, result });
  }

  const error = response["error"];
  if (error === null || typeof error !== "object" || Array.isArray(error)) return invalidEnvelope();
  const fields = error as ControlObject;
  if (
    !hasOnlyKeys(fields, ["code", "message", "data"]) ||
    !hasRequiredKeys(fields, ["code", "message"])
  ) {
    return invalidEnvelope();
  }
  const code = fields["code"];
  const message = fields["message"];
  const data = fields["data"];
  if (
    typeof code !== "number" ||
    !Number.isSafeInteger(code) ||
    typeof message !== "string" ||
    (Object.hasOwn(fields, "data") && data === undefined)
  ) {
    return invalidEnvelope();
  }
  return encodeEnvelope({
    ...common,
    error: {
      code,
      message,
      ...(data === undefined ? {} : { data }),
    },
  });
}

/** Dispatch only validated requests/notifications; notification return values are discarded. */
export function dispatchRpcCall<T>(
  frame: Uint8Array,
  dispatch: (call: RpcCallEnvelope) => T,
): T | undefined {
  return dispatchControlFrame(frame, (value) => {
    const call = readEnvelope(value);
    if (call.kind === "request") return dispatch(call);
    if (call.kind === "notification") {
      dispatch(call);
      return undefined;
    }
    return invalidEnvelope();
  });
}

/** Correlate before invoking the response handler; unknown-ID errors never match. */
export function receiveRpcResponse<T>(
  frame: Uint8Array,
  expectedId: RpcId,
  receive: (response: Extract<RpcResponseEnvelope, { kind: "response" }>) => T,
): T {
  if (!isRpcId(expectedId)) return invalidEnvelope();
  return dispatchControlFrame(frame, (value) => {
    const response = readEnvelope(value);
    if (response.kind !== "response") return invalidEnvelope();
    if (response.id !== expectedId || typeof response.id !== typeof expectedId) {
      throw new TypeError("JSON-RPC response ID mismatch");
    }
    return receive(response);
  });
}
