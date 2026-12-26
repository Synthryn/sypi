/** The catalogue's internal state and the small helpers that need no catalogue instance. */
import type { RpcId, RpcResponseEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import type { Deferred } from "./http-transport-shared.ts";
import type { ClientWait } from "./client-requests.ts";
import type {
  CurrentMcpCatalogueEntry,
  CurrentMcpCatalogueFamily,
  CurrentMcpCatalogueProvenance,
  CurrentMcpCatalogueScope,
} from "./tool-catalogue.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;

export type CatalogueResponse = Extract<RpcResponseEnvelope, { readonly kind: "response" }>;

export interface PendingRequest {
  readonly id: RpcId;
  readonly result: Deferred<CatalogueResponse>;
  readonly invocationFamily?: "tools" | "resources" | "prompts";
  acceptedInvocationResult?: ControlObject;
  /** Restarts the time limit; present on calls that asked for progress. */
  readonly progress?: () => void;
}

export interface DiscoveryBudget {
  readonly method: string;
  deadline: number;
  frames: number;
  bytes: number;
}

export interface CatalogueState {
  supported: boolean;
  listChanged: boolean;
  revision: number;
  /** The entries are from before a change the server announced. */
  stale?: boolean;
  entries?: readonly CurrentMcpCatalogueEntry[];
}
export interface ActiveCatalogue extends CatalogueState {
  readonly scope: CurrentMcpCatalogueScope;
  readonly controller: AbortController;
  readonly timeoutMs: number;
  readonly callTimeoutMs: number;
  /** The revision the server answered with. */
  revisionName?: string;
  refreshTimer?: ReturnType<typeof setTimeout>;
  readonly wait: ClientWait;
  readonly provenance: CurrentMcpCatalogueProvenance;
  ready: boolean;
  instructions?: string;
  subscribe: boolean;
  readonly subscriptions: Set<string>;
  transport?: CurrentMcpTransport;
  closeTransport?: () => void;
  abortListener?: () => void;
  readonly catalogues: Partial<Record<CurrentMcpCatalogueFamily, CatalogueState>>;
  pending?: PendingRequest;
  refresh?: Promise<readonly CurrentMcpCatalogueEntry[]>;
  refreshFamily?: CurrentMcpCatalogueFamily;
  discovery?: DiscoveryBudget;
  invocation?: DiscoveryBudget;
}

export const CATALOGUE_FAMILIES = {
  tools: {
    capability: "tools",
    method: "tools/list",
    resultField: "tools",
    label: "tool",
    listChanged: "notifications/tools/list_changed",
  },
  resources: {
    capability: "resources",
    method: "resources/list",
    resultField: "resources",
    label: "resource",
    listChanged: "notifications/resources/list_changed",
  },
  resourceTemplates: {
    capability: "resources",
    method: "resources/templates/list",
    resultField: "resourceTemplates",
    label: "resource template",
    listChanged: "notifications/resources/list_changed",
  },
  prompts: {
    capability: "prompts",
    method: "prompts/list",
    resultField: "prompts",
    label: "prompt",
    listChanged: "notifications/prompts/list_changed",
  },
} satisfies Record<
  CurrentMcpCatalogueFamily,
  {
    readonly capability: string;
    readonly method: string;
    readonly resultField: string;
    readonly label: string;
    readonly listChanged: string;
  }
>;

export class CatalogueInvalidatedError extends Error {}

export function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MCP tool catalogue stopped");
}

export function managedTransport(transport: CurrentMcpTransport): {
  readonly transport: CurrentMcpTransport;
  readonly close: () => void;
} {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    transport.close();
  };
  return {
    transport: {
      send: (frame) =>
        closed ? Promise.reject(new Error("MCP transport is closed")) : transport.send(frame),
      receive: () => transport.receive(),
      ...(transport.listen ? { listen: transport.listen.bind(transport) } : {}),
      close,
    },
    close,
  };
}

export function validTimeout(value: number | undefined, maximum = MAX_TIMEOUT_MS): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > maximum) {
    throw new RangeError(`MCP tool catalogue timeout must be between 1 and ${maximum}ms`);
  }
  return timeout;
}
