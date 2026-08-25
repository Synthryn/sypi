import type {
  RemoteDecisionRequest,
  RemoteDecisionResponse,
  RemoteMultiAgentAdapter,
} from "./capabilities.ts";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { RemoteEventHub } from "./events.ts";
import type { PushService } from "./push.ts";
import type { RemoteCapabilityService } from "./server-capabilities.ts";
import type { RequestVerifier } from "./security.ts";
import type { ApprovalRule, RemoteStore } from "./store.ts";
import type { TailscaleCommandRunner, TailscaleStatus } from "./tailscale.ts";
import type { TerminalService } from "./terminal.ts";

export const DECISION_TIMEOUT_MS = 5 * 60_000;
export const ENTRY_WINDOW_SIZE = 240;
export const MAX_INTERACTIVE_STREAMS = 32;

export interface PendingDecision {
  readonly request: RemoteDecisionRequest;
  readonly resolve: (response: RemoteDecisionResponse | undefined) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

export interface AuthenticatedRequest {
  readonly deviceId: string;
  readonly body: Uint8Array;
}

export interface ManagedSession {
  readonly path: string;
  readonly id: string;
  readonly name?: string;
}

export interface RemoteAddress {
  readonly localUrl: string;
  readonly remoteUrl?: string;
  readonly pairUrl: string;
  readonly expiresAt: number;
  readonly tailscale: TailscaleStatus;
}

export interface RemoteServerOptions {
  readonly multiAgent?: RemoteMultiAgentAdapter;
  readonly tailscaleCommandRunner?: TailscaleCommandRunner;
}

export interface RemoteRouteHost {
  readonly api: ExtensionAPI;
  readonly events: RemoteEventHub;
  readonly store: RemoteStore;
  readonly verifier: RequestVerifier;
  readonly push: PushService;
  readonly terminal: TerminalService;
  readonly capabilities: RemoteCapabilityService;
  readonly multiAgent: RemoteMultiAgentAdapter;
  readonly pending: Map<string, PendingDecision>;
  context(): ExtensionCommandContext;
  bind(context: ExtensionCommandContext): void;
  listManagedSessions(): Promise<readonly ManagedSession[]>;
  snapshot(): Promise<unknown>;
  refreshResponder(): void;
  releasePending(): void;
  interactiveStreams(): number;
  incrementInteractiveStreams(): void;
  decrementInteractiveStreams(): void;
  hasIdempotency(key: string): boolean;
  rememberIdempotency(key: string): void;
  forgetIdempotency?(key: string): void;
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function clampedInteger(
  value: string | null,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(parsed)));
}

export function matchesRule(rule: ApprovalRule, request: RemoteDecisionRequest): boolean {
  const agent = rule.agent.trim().toLocaleLowerCase();
  return (
    request.kind === "permission" &&
    (agent === "*" || agent === request.agentName.toLocaleLowerCase()) &&
    request.prompt.toLocaleLowerCase().includes(rule.contains.toLocaleLowerCase())
  );
}
