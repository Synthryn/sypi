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
  const mode = permissionPromptMode(authority, request.tool);
  if (mode === "forward") {
    return request;
  }
  if (mode === "allow" && authority.currentSessionMode() === "auto") {
    return {
      ...request,
      ...(request.prompt === undefined ? {} : { prompt: autoApprovalChoice }),
    };
  }
  if (request.prompt === undefined) return request;
  const promptless: AuthorityRequest = { ...request };
  Reflect.deleteProperty(promptless, "prompt");
  return promptless;
}

async function autoApprovalChoice(
  _title: string,
  options: readonly string[],
): Promise<string | undefined> {
  return options.includes("allow once") ? "allow once" : undefined;
}
