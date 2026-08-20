import type { SubagentMergeResult } from "./subagent-facade.ts";
import type { SubagentAgentSnapshot } from "./subagent-snapshots.ts";

export type RemoteAgentCommand =
  | {
      readonly op: "spawn";
      readonly name: string;
      readonly task: string;
      readonly worktree: boolean;
      readonly ticket?: string;
    }
  | { readonly op: "use"; readonly name: string }
  | { readonly op: "send"; readonly agentId: string; readonly text: string }
  | { readonly op: "cancel"; readonly agentId: string }
  | { readonly op: "rename"; readonly agentId: string; readonly name: string }
  | { readonly op: "reorder"; readonly agentId: string; readonly direction: -1 | 1 }
  | { readonly op: "merge"; readonly agentId: string }
  | { readonly op: "prune"; readonly agentId: string };

export interface RemoteAgentSnapshot {
  readonly sessionId: string;
  readonly cwd: string;
  readonly activeAgent?: string;
  readonly availableAgents: readonly string[];
  readonly records: readonly SubagentAgentSnapshot[];
}

export interface RemoteAgentProvider {
  readonly sessionId: string;
  snapshot(): RemoteAgentSnapshot;
  command(command: RemoteAgentCommand): Promise<SubagentMergeResult>;
}

export type RemoteDecisionKind = "permission" | "confirm" | "question";

export interface RemoteDecisionRequest {
  readonly id: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly kind: RemoteDecisionKind;
  readonly prompt: string;
  readonly detail?: unknown;
}

export interface RemoteDecisionResponse {
  readonly requestId: string;
  readonly value: string;
}

export interface RemoteDecisionResponder {
  readonly sessionId: string;
  respond(request: RemoteDecisionRequest): Promise<RemoteDecisionResponse | undefined>;
}

export type RemoteAgentRegistryEvent =
  | { readonly type: "providers" }
  | { readonly type: "activity"; readonly sessionId?: string };

type RegistryListener = (event: RemoteAgentRegistryEvent) => void;

/** Shared process-local seam between the core agent manager and optional remote surfaces. */
export class RemoteAgentRegistry {
  readonly #providers = new Map<string, RemoteAgentProvider>();
  readonly #responders = new Map<string, RemoteDecisionResponder[]>();
  readonly #listeners = new Set<RegistryListener>();
  #decisionSequence = 0;

  registerProvider(provider: RemoteAgentProvider): () => void {
    this.#providers.set(provider.sessionId, provider);
    this.#emit({ type: "providers" });
    return () => {
      if (this.#providers.get(provider.sessionId) !== provider) return;
      this.#providers.delete(provider.sessionId);
      this.#emit({ type: "providers" });
    };
  }

  provider(sessionId: string): RemoteAgentProvider | undefined {
    return this.#providers.get(sessionId);
  }

  snapshots(): RemoteAgentSnapshot[] {
    return [...this.#providers.values()].map((provider) => provider.snapshot());
  }

  registerResponder(responder: RemoteDecisionResponder): () => void {
    const responders = this.#responders.get(responder.sessionId) ?? [];
    responders.push(responder);
    this.#responders.set(responder.sessionId, responders);
    return () => {
      const current = this.#responders.get(responder.sessionId);
      if (current === undefined) return;
      const index = current.lastIndexOf(responder);
      if (index !== -1) current.splice(index, 1);
      if (current.length === 0) this.#responders.delete(responder.sessionId);
    };
  }

  subscribe(listener: RegistryListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  invalidate(sessionId?: string): void {
    this.#emit({ type: "activity", ...(sessionId === undefined ? {} : { sessionId }) });
  }

  async requestDecision(
    request: Omit<RemoteDecisionRequest, "id">,
    fallback: () => Promise<string>,
  ): Promise<string> {
    const full: RemoteDecisionRequest = {
      ...request,
      id: `${request.sessionId}:${(this.#decisionSequence += 1)}`,
    };
    const responders = this.#responders.get(request.sessionId);
    if (responders !== undefined) {
      for (const responder of responders.toReversed()) {
        try {
          const response = await responder.respond(full);
          if (response?.requestId === full.id) return response.value;
        } catch {
          // A disconnected responder yields to the next live surface or local UI.
        }
      }
    }
    return fallback();
  }

  #emit(event: RemoteAgentRegistryEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
}

export const remoteAgentRegistry = new RemoteAgentRegistry();
