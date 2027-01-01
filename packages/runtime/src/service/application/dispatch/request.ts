import type { RpcCallEnvelope } from "../../../../../protocol/src/rpc-envelope.ts";
import type { PrivateLocalPrincipal } from "../../local-service.ts";
import type { RuntimeMethod } from "../private-rules.ts";

/** One admitted RPC request, as handed to the per-namespace handlers. */
export interface DispatchRequest {
  readonly frame: Uint8Array;
  /** Its method has a rule, so a handler cannot name one that has none. */
  readonly call: Extract<RpcCallEnvelope, { kind: "request" }> & { readonly method: RuntimeMethod };
  readonly principal: PrivateLocalPrincipal;
  readonly sendFrame: (frame: Uint8Array) => boolean;
  readonly connectionId: string;
  /** Set by internal paths that re-enter dispatch on a person's behalf; never by a client. */
  readonly reentry?: true;
}

/** Returned by a handler that does not own the request's method. */
export const UNHANDLED = Symbol("unhandled");

export type DispatchResult = Uint8Array | undefined | typeof UNHANDLED;
