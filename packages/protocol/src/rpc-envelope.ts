import {
  dispatchControlFrame,
  parseControlFrame,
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
  return readEnvelope(parseControlFrame(frame).value);
}

function encodeEnvelope(value: ControlObject): Uint8Array {
  const json = JSON.stringify(value, (_key, entry: unknown) => {
    if (
      entry === undefined ||
      typeof entry === "bigint" ||
      typeof entry === "function" ||
      typeof entry === "symbol" ||
      (typeof entry === "number" &&
        (!Number.isFinite(entry) || (Number.isInteger(entry) && !Number.isSafeInteger(entry))))
    ) {
      return invalidEnvelope();
    }
    return entry;
  });
  if (json === undefined) return invalidEnvelope();
  const frame = new TextEncoder().encode(`${json}\n`);
  readEnvelope(parseControlFrame(frame).value);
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
  if (body === null || typeof body !== "object" || Array.isArray(body)) return invalidEnvelope();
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
