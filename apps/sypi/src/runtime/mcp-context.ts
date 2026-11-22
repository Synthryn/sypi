import type { ControlResult } from "./control.ts";

/** A slash command a server's prompt is mapped to in the MCP settings. */
export interface McpPromptCommand {
  readonly serverId: string;
  readonly command: string;
  /** The server's own name of the prompt. */
  readonly prompt: string;
}

export type McpMappings =
  | { readonly ok: true; readonly commands: readonly McpPromptCommand[] }
  | { readonly ok: false; readonly reason: string };

/** A resource or prompt a server advertises. Listing it reads nothing. */
export interface McpContextItem {
  readonly reference: string;
  readonly family: "resource" | "prompt";
  readonly name: string;
}

export type McpContextPage =
  | { readonly ok: true; readonly items: readonly McpContextItem[]; readonly next?: string }
  | { readonly ok: false; readonly reason: string };

export type McpGrantDecision = "deny" | "allow-once" | "always-workspace" | "always-all";

export interface McpConsentOffer {
  readonly id: string;
  /** How far the grant reaches: `workspace` or `all-workspaces`. */
  readonly scope: string;
  readonly risk: string;
  readonly highRisk: boolean;
}

/** One exact operation the runtime waits for a person to allow or refuse. */
export interface McpConsent {
  readonly operation: string;
  readonly target: string;
  readonly serverId: string;
  readonly arguments: Readonly<Record<string, string>>;
  /** The choices only the runtime may issue. */
  offers(): Promise<
    | { readonly ok: true; readonly offers: readonly McpConsentOffer[]; readonly defaultId: string }
    | { readonly ok: false; readonly reason: string }
  >;
  decide(
    decision: McpGrantDecision,
    offerId: string,
    highRiskConfirmed: boolean,
  ): Promise<ControlResult>;
}

export interface McpContextRequest {
  readonly operationId: string;
  readonly serverId: string;
  /** A listed reference, or `command:<name>` for a mapped prompt command. */
  readonly reference: string;
  readonly arguments: Readonly<Record<string, string>>;
}

export type McpContextOutcome =
  | {
      readonly status: "completed" | "denied" | "unknown" | "unavailable";
      readonly reason?: string;
    }
  | { readonly status: "stale" };

export type McpOriginal =
  | {
      readonly status: "available";
      readonly text: string;
      readonly offset: number;
      readonly bytes: number;
      readonly truncated: boolean;
      readonly totalBytes: number;
      readonly serverId: string;
    }
  | { readonly status: "unavailable" | "expired" }
  | { readonly status: "failed"; readonly reason: string };

/**
 * What MCP context needs of the runtime: the prompt mappings, the advertised resources and
 * prompts, one consented operation at a time and the output the runtime stored for it. Nothing
 * here reaches the model; the person decides what to do with the output.
 */
export interface McpContextSource {
  /** Identifies the profile every operation belongs to; `undefined` while none is open. */
  owner(): string | undefined;
  mappings(): Promise<McpMappings>;
  page(serverId: string, cursor?: string): Promise<McpContextPage>;
  /** Runs the operation; `onConsent` receives the consent the runtime asks for on the way. */
  invoke(
    request: McpContextRequest,
    onConsent: (consent: McpConsent) => void,
  ): Promise<McpContextOutcome>;
  cancel(operationId: string): Promise<ControlResult>;
  original(operationId: string, offset: number): Promise<McpOriginal>;
}

const UNAVAILABLE = "this runtime does not expose MCP context";

export function unavailableMcpContext(): McpContextSource {
  return {
    owner: () => undefined,
    mappings: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    page: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    invoke: () => Promise.resolve({ status: "unavailable", reason: UNAVAILABLE }),
    cancel: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    original: () => Promise.resolve({ status: "unavailable" }),
  };
}
