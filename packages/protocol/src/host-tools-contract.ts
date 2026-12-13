import type { ControlObject, ControlValue } from "./session-contract.ts";

/** Client to runtime: replaces the tools this connection offers the model. */
export const HOST_TOOLS_SET = "client.hosttools.set";
/** Client to runtime: the final answer to a call the model made. */
export const HOST_TOOLS_RESULT = "client.hosttools.result";
/** Client to runtime: progress on a call; it keeps the call's deadline from running out. */
export const HOST_TOOLS_UPDATE = "client.hosttools.update";
/** Runtime to the declaring connection only: the model called a tool. */
export const HOST_TOOLS_CALL = "runtime.hosttools.call";
/** Runtime to the declaring connection only: the call was aborted; sent once. */
export const HOST_TOOLS_CANCEL = "runtime.hosttools.cancel";

export const HOST_TOOL_LIMITS = Object.freeze({
  tools: 64,
  schemaBytes: 16 * 1024,
  descriptionBytes: 2 * 1024,
  resultBytes: 256 * 1024,
  timeoutMs: 60_000,
  /** One call's overall cap; updates restart the 60 s wait but never extend past this. */
  callMs: 10 * 60_000,
});

/** The server identity every host tool carries in the runtime's consent notices; configured servers are `sha256:` digests. */
export const HOST_TOOLS_SERVER = "host-tools";

/**
 * The server identity of one connection's host tools. A lasting grant is keyed on it, so a grant made
 * on one connection never covers the same tool and schema on another; `owner` is the connection id
 * `client.hosttools.set` returns.
 */
export const hostToolsIdentity = (owner: string): string => `${HOST_TOOLS_SERVER}:${owner}`;

export const HOST_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/u;

/** What the program that connected declares: the model sees `name`, `description` and `parameters`. */
export interface HostToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly label?: string;
  /** A JSON Schema object for the arguments. */
  readonly parameters: ControlObject;
}

export interface HostToolCall {
  readonly callId: string;
  /** The id the model gave this call, as the provider sent it. */
  readonly toolCallId: string;
  readonly name: string;
  readonly arguments: ControlObject;
}

export interface HostToolResult {
  readonly callId: string;
  readonly content: readonly ControlValue[];
  readonly isError?: boolean;
}
