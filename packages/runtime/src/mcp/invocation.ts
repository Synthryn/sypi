import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpCatalogueEntry, CurrentMcpContextFamily } from "./tool-catalogue.ts";

interface CurrentMcpInvocationInput<F extends "tools" | CurrentMcpContextFamily> {
  readonly entry: CurrentMcpCatalogueEntry<F>;
  readonly arguments: ControlObject;
  readonly authorizeInvocation?: () => boolean;
  readonly signal?: AbortSignal;
}
export interface CurrentMcpToolInvocation extends CurrentMcpInvocationInput<"tools"> {
  /** The model's own id for the tool call, when the provider gave one. */
  readonly toolCallId?: string;
}
export type CurrentMcpContextInvocation = CurrentMcpInvocationInput<CurrentMcpContextFamily>;
export type CurrentMcpInvocationResult =
  | { readonly status: "denied" }
  | { readonly status: "completed"; readonly value: ControlObject }
  | { readonly status: "unknown"; readonly diagnostic?: string };
