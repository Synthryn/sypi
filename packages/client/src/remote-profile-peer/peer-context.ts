import type { GrantDecision } from "../../../runtime/src/service/grants.ts";
import type { McpContextApproval } from "../../../runtime/src/mcp/context-consent.ts";
import type { McpContextRequest } from "../../../protocol/src/mcp-context.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { PrivateRuntimeProfileSummary } from "../../../runtime/src/service/application/types.ts";
import type {
  PrivateSavedSidebarRead,
  GuardedReply,
  PrivateProfileEditorState,
} from "../../../runtime/src/profiles/drafts/types.ts";
import type { PrivateNextDestination } from "../../../protocol/src/provider-destination.ts";
import type { PrivateLocalConnection } from "../local-connection.ts";
import type { CachedProfileView, SavedDemand } from "./peer-state.ts";
import type { McpApproval, DisplayedGrantChoice } from "./approval-wire.ts";
import type { RemoteWorkspaceSnapshot } from "../remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../snapshot.ts";

/**
 * The state and helpers one remote profile peer's stages and method groups share. `createRemoteProfilePeer`
 * creates the object and runs each install stage in order; every member is assigned by the stage named
 * in the comment above it.
 */
export interface PeerContext {
  // peer-state.ts
  connection: PrivateLocalConnection;
  views: Map<string, CachedProfileView>;
  mcpContextRequests: Map<string, McpContextRequest>;
  selectionTokens: Map<string, string>;
  commandIds: Map<string, string>;
  profiles: readonly PrivateRuntimeProfileSummary[];
  skillsWriteGenerations: Map<string, number>;
  requestNumber: number;
  selectedProfileId: string | undefined;
  selectedSession: RuntimeClientSnapshot["session"] | undefined;
  /** Where the selected session's next message goes: its own model, else its profile's default. */
  sessionDestination: PrivateNextDestination | undefined;
  selectionGeneration: number;
  workspaceIssued: number;
  recordedSessionFilterScope: Pick<EventHistoryIdentity, "runtimeId" | "historyId"> | undefined;
  editorStates: Map<string, PrivateProfileEditorState>;
  issued: Map<string, number>;
  epochs: Map<string, number>;
  summaryCuts: WeakMap<
    object,
    {
      readonly issued: ReadonlyMap<string, number>;
      readonly sequence: number;
      readonly epoch: number;
    }
  >;
  summaryVersions: Map<string, number>;
  replyFences: WeakMap<
    object,
    {
      readonly profileId: string;
      readonly sequence: number | undefined;
      readonly epoch: number;
      readonly profileEpoch: number;
      readonly workspaceSequence?: number;
    }
  >;
  peerEpoch: number;
  disconnected: boolean;
  savedGeneration: number;
  savedProducer: PrivateSavedSidebarRead["producer"] | undefined;
  bootstrapOverflow: boolean;
  deferredSavedNotices: Map<string, number>;
  savedSidebar: Map<string, PrivateSavedSidebarRead>;
  savedListeners: Set<() => void>;
  savedCuts: WeakMap<object, { generation: number; order: number }>;
  savedReadOrder: number;
  savedDemandGeneration: number;
  foregroundPending: number;
  savedActive: SavedDemand | undefined;
  savedDemand: SavedDemand | undefined;
  invalidateSaved: () => void;
  announceSaved: () => void;

  // rpc-call.ts
  decideMcpConsent: (
    approval: McpApproval | McpContextApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ) => Promise<void>;
  call: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  assertReplyFence: (value: unknown) => void;

  // profile-views.ts
  guardedCall: (
    method: string,
    profileId: string,
    params: Record<string, unknown>,
  ) => Promise<GuardedReply<ControlObject> | { readonly status: "stale" }>;
  cacheView: (value: unknown) => CachedProfileView;
  skillProfileMutation: (
    action: string,
    profileId: string,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  updateProfiles: (value: unknown) => void;

  // saved-sidebar.ts
  acceptSaved: (
    snapshot: Record<string, unknown>,
    profileId: string,
    cut: { generation: number; order: number } | undefined,
  ) => RemoteWorkspaceSnapshot["savedSidebar"];
  foreground: <T>(operation: () => Promise<T>) => Promise<T>;
  refreshSavedSidebar: (owner: SavedDemand["owner"], signal?: AbortSignal) => Promise<void>;

  // workspace-view.ts
  workspace: (value: unknown) => RemoteWorkspaceSnapshot;
  current: (profileId: string) => CachedProfileView;
}
