import type { AuthorityRequest, AuthorityVerdict } from "./tool-authority-contract.ts";
import { permissionPromptMode, type ToolAuthority } from "./tool-authority.ts";

/** Deny a subagent request for a tool outside its parent's grant. */
export function ceilingRejection(
  authority: ToolAuthority,
  request: AuthorityRequest,
): AuthorityVerdict | undefined {
  const tools = authority.ceiling().tools;
  if (tools === undefined || tools.includes(request.tool)) return undefined;
  return {
    outcome: "reject",
    gate: "security",
    reason: `sypi authority: this subagent was not granted the \`${request.tool}\` tool`,
    remedy: "ask the owning session to run it, or spawn the subagent with that tool granted",
  };
}

export function requestForPolicy(
  authority: ToolAuthority,
  request: AuthorityRequest,
): AuthorityRequest {
  if (request.prompt === undefined || permissionPromptMode(authority, request.tool) === "forward") {
    return request;
  }
  const promptless: AuthorityRequest = { ...request };
  Reflect.deleteProperty(promptless, "prompt");
  return promptless;
}
