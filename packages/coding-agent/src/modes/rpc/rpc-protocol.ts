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

export function success(
  id: string | undefined,
  command: string,
  data?: object | null,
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
