import type { McpClientHandlers } from "./client-requests.ts";
import type { McpCredential } from "./credentials.ts";
import type { McpContextEntry } from "../../../protocol/src/mcp-context.ts";
import type { McpBudget } from "./connection-runtime.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import type { SharedMcpStdio } from "./modern-stdio.ts";
import type { ModernContextCatalogue } from "./modern-context-catalogue.ts";
import type { ModernToolCatalogue } from "./modern-tool-catalogue.ts";
import type {
  EffectiveMcpSettings,
  McpServerProtocolVersion,
  McpServerSetting,
} from "./settings.ts";
import type { OwnedSession } from "../commands/process-runner.ts";
import type { SharedMcpConnections } from "./shared-connections.ts";
import type {
  CurrentMcpCatalogue,
  CurrentMcpCatalogueEntry,
  CurrentMcpContextFamily,
} from "./tool-catalogue.ts";

export interface McpConnectionStatus {
  readonly serverId: string;
  readonly profileId: string;
  readonly status: "connecting" | "connected" | "disconnected" | "unavailable";
  readonly tools: number;
  /** Names of the tools the server offers, as the server calls them; empty until connected. */
  readonly toolNames: readonly string[];
  /** Tools the server offers that the include/exclude setting keeps from the model. */
  readonly hiddenTools: readonly string[];
  readonly commandOutcome: "not-applicable" | "not-started" | "running" | "completed" | "unknown";
  readonly protocolVersion: McpServerProtocolVersion;
  readonly excludedTools: readonly string[];
  readonly stalePinnedTools: readonly string[] | null;
}

export interface CachedContextEntry {
  readonly view: McpContextEntry;
  readonly raw: CurrentMcpCatalogueEntry<CurrentMcpContextFamily>;
  readonly bytes: number;
}
export interface ContextSnapshot {
  readonly binding: string;
  readonly sources: Partial<
    Record<CurrentMcpContextFamily, readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]>
  >;
  readonly entries: readonly CachedContextEntry[];
}

export interface Connection {
  readonly profileId: string;
  readonly serverId: string;
  readonly transportBinding: string;
  protocolVersion: McpServerProtocolVersion;
  readonly identity: string;
  readonly controller: AbortController;
  readonly transport: McpServerSetting["transport"];
  readonly credential: McpCredential | undefined;
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  catalogue: CurrentMcpCatalogue<"tools"> | ModernToolCatalogue | undefined;
  modernGeneration?: ModernHttpGeneration;
  /** The one process of a current-era stdio server. */
  stdio?: SharedMcpStdio;
  contextCatalogue?: ModernContextCatalogue;
  contexts?: ContextSnapshot;
  stopListening?: () => void;
  /** Set from a notice that the tool list changed until it is read again. */
  relistTimer?: ReturnType<typeof setTimeout>;
  lastUsed: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  contextPending: boolean;
  client?: McpClientHandlers;
  discoveryGeneration: number;
  refreshing: boolean;
  excludedTools: readonly string[];
  status: McpConnectionStatus["status"];
  commandOutcome: McpConnectionStatus["commandOutcome"];
  /** The stdio launch's env values, kept so the server's results can be checked for them. */
  env?: Readonly<Record<string, string>>;
  cleanup: Promise<void>;
  pending?: Promise<void>;
  shared?: SharedMcpConnections;
}

export interface McpConnectionRuntimeOptions {
  readonly workspaceIdentity: string;
  readonly settings: (profileId: string) => EffectiveMcpSettings;
  readonly credential?: (profileId: string, server: McpServerSetting) => McpCredential | undefined;
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** Read when a connection starts or re-discovers, so a changed setting applies to the next one. */
  readonly budget?: () => McpBudget;
  /** Changes when a stored environment value of a stdio server does, so its process is replaced. */
  readonly envRevision?: (profileId: string, server: McpServerSetting) => string;
  /** Minutes a connected server may sit unused before it is stopped; 0 or absent never stops one. Read on each use. */
  readonly idleStopMinutes?: () => number;
  /** A server with more tools than this is folded into one tool for the model; 0 or absent never folds. Read on each selection. */
  readonly foldThreshold?: () => number;
  /** The registry to share connections through, or undefined to give each runtime its own. Read on each connect. */
  readonly shared?: () => SharedMcpConnections | undefined;
  /** Whether a current-protocol server's change notices are acted on, and how long a burst is gathered first. */
  readonly notifications?: () => { readonly enabled: boolean; readonly debounceMs: number };
  /** The client side of a connection to a current-protocol server; without it the server is offered nothing. */
  readonly client?: (profileId: string, server: McpServerSetting) => McpClientHandlers;
  readonly launch: (input: {
    readonly profileId: string;
    readonly server: McpServerSetting & {
      readonly transport: Extract<McpServerSetting["transport"], { readonly kind: "stdio" }>;
    };
    readonly signal: AbortSignal;
    readonly isCurrent: () => boolean;
    readonly onStdout: (chunk: Buffer) => void;
    /** The session that wants the server, when one does. */
    readonly askedIn?: string | undefined;
  }) => Promise<{
    readonly session: OwnedSession;
    readonly env?: Readonly<Record<string, string>>;
    readonly settled: Promise<"completed" | "unknown">;
  }>;
}
