import type { McpClientHandlers } from "./client-requests.ts";
import type { McpCredential } from "./credentials.ts";
import type { McpContextEntry } from "../../../protocol/src/mcp-context.ts";
import type { McpConnectionStatus } from "./connection-runtime.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import type { ModernContextCatalogue } from "./modern-context-catalogue.ts";
import type { ModernToolCatalogue } from "./modern-tool-catalogue.ts";
import type { McpServerProtocolVersion, McpServerSetting } from "./settings.ts";
import type { SharedMcpConnections } from "./shared-connections.ts";
import type {
  CurrentMcpCatalogue,
  CurrentMcpCatalogueEntry,
  CurrentMcpContextFamily,
} from "./tool-catalogue.ts";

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
  readonly protocolVersion: McpServerProtocolVersion;
  readonly identity: string;
  readonly controller: AbortController;
  readonly transport: McpServerSetting["transport"];
  readonly credential: McpCredential | undefined;
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  catalogue: CurrentMcpCatalogue<"tools"> | ModernToolCatalogue | undefined;
  modernGeneration?: ModernHttpGeneration;
  contextCatalogue?: ModernContextCatalogue;
  contexts?: ContextSnapshot;
  stopListening?: () => void;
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
