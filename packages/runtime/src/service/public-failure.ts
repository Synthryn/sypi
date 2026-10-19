import { types } from "node:util";
import {
  encodePublicFailure,
  parsePublicInbound,
  PublicContractError,
  PublicWireError,
  type PublicErrorKind,
  type PublicLimits,
} from "../../../protocol/src/public-session-contract.ts";

export type PublicFailureProjection = {
  readonly reply: Uint8Array | null;
  readonly close: boolean;
};

/** Projects data only; the transport remains responsible for closing its connection. */
export function projectPublicFailure(
  frame: Uint8Array,
  failure: unknown,
  selected: PublicLimits,
): PublicFailureProjection {
  if (
    frame.byteLength > selected.frameBytes ||
    frame[frame.byteLength - 1] !== 0x0a ||
    frame.subarray(0, frame.byteLength - 1).includes(0x0a)
  )
    return { reply: null, close: true };

  let requestId: string | null;
  let code = -32000;
  let message = "Request unavailable";
  let kind: PublicErrorKind | undefined = "unavailable";
  let close = false;
  try {
    const request = parsePublicInbound(frame, selected);
    if (request === null) return { reply: null, close: false };
    requestId = request.id;
  } catch (error) {
    // Only parser-produced errors supply correlation; the supplied failure never does.
    if (!(error instanceof PublicWireError)) return { reply: null, close: true };
    requestId = error.id;
    code = error.code;
    kind = undefined;
    close = code === -32700 || code === -32600;
    message =
      code === -32700
        ? "Parse error"
        : code === -32600
          ? "Invalid request"
          : code === -32601
            ? "Method not found"
            : "Invalid params";
  }

  if (
    code === -32000 &&
    failure !== null &&
    typeof failure === "object" &&
    !types.isProxy(failure) &&
    Object.getPrototypeOf(failure) === PublicContractError.prototype
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(failure, "kind");
    if (descriptor && Object.hasOwn(descriptor, "value") && typeof descriptor.value === "string") {
      // The encoder validates the closed approved kind set, without inspecting the exception.
      kind = descriptor.value as PublicErrorKind;
    }
  }
  try {
    return {
      reply: encodePublicFailure(
        requestId,
        { code, message, ...(kind === undefined ? {} : { data: { kind } }) },
        selected,
      ),
      close,
    };
  } catch {
    // One fixed fallback only; unusable selected limits cannot trigger recursive encoding.
    if (code === -32000 && kind !== "unavailable") {
      try {
        return {
          reply: encodePublicFailure(
            requestId,
            { code: -32000, message: "Request unavailable", data: { kind: "unavailable" } },
            selected,
          ),
          close,
        };
      } catch {
        return { reply: null, close: true };
      }
    }
    return { reply: null, close: true };
  }
}
