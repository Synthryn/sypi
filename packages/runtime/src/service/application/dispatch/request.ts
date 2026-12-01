import type { RpcCallEnvelope } from "../../../../../protocol/src/rpc-envelope.ts";
import type { PrivateLocalPrincipal } from "../../local-service.ts";

/** One admitted RPC request, as handed to the per-namespace handlers. */
export interface DispatchRequest {
  readonly frame: Uint8Array;
  readonly call: Extract<RpcCallEnvelope, { kind: "request" }>;
  readonly principal: PrivateLocalPrincipal;
  readonly sendFrame: (frame: Uint8Array) => boolean;
  readonly connectionId: string;
}

/** Returned by a handler that does not own the request's method. */
export const UNHANDLED = Symbol("unhandled");

export type DispatchResult = Uint8Array | undefined | typeof UNHANDLED;
