/**
 * RPC mode wire-format helpers: envelope construction and the single stdout
 * writer. Split out of rpc-mode.ts so both the mode driver and the command
 * handlers can format responses without depending on each other.
 */
import { writeRawStdout } from "../../core/output-guard.ts";
import { serializeJsonLine } from "./jsonl.ts";
import type { RpcExtensionUIRequest, RpcResponse } from "./rpc-types.ts";

export function output(obj: RpcResponse | RpcExtensionUIRequest | object): void {
  writeRawStdout(serializeJsonLine(obj));
}

type SuccessResponse = Extract<RpcResponse, { success: true }>;
type SuccessCommand = SuccessResponse["command"];
/** The `data` payload rpc-types pairs with one command, or never for the bare ones. */
type SuccessData<C extends SuccessCommand> =
  Extract<SuccessResponse, { command: C }> extends { data: infer D } ? D : never;

/**
 * Generic over the command literal so the compiler holds each response to the
 * exact payload rpc-types pairs with that command. The envelope is still
 * assembled by spread, which no conditional return type can track, so the
 * assertion covers only the object's own construction — never the payload.
 */
export function success<C extends SuccessCommand>(
  id: string | undefined,
  command: C,
  data?: SuccessData<C>,
): RpcResponse {
  if (data === undefined) {
    return {
      type: "response",
      command,
      success: true,
      ...(id === undefined ? {} : { id }),
    } as RpcResponse;
  }
  return {
    type: "response",
    command,
    success: true,
    data,
    ...(id === undefined ? {} : { id }),
  } as RpcResponse;
}

export function error(id: string | undefined, command: string, message: string): RpcResponse {
  return {
    type: "response",
    command,
    success: false,
    error: message,
    ...(id === undefined ? {} : { id }),
  };
}
