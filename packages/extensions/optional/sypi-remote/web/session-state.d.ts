import type { SendState } from "./send-state.js";

export interface SessionState {
  readonly id: string;
  lastUsed: number;
  composerDraft: string;
  attachments: unknown[];
  pendingRequests: number;
  sendStates: Map<string, SendState>;
  sendSequence: number;
  eventMessages: Map<string, Readonly<Record<string, unknown>>>;
  streamMessage: Readonly<Record<string, unknown>> | undefined;
  streamMessageKey: string | undefined;
  streamMessageEnded: boolean;
  readonly messageRenderCache: Map<string, unknown>;
  remoteMessageRows: unknown;
  remoteMessageRowsSource: unknown;
  messageProjection: unknown;
  messageProjectionSource: unknown;
  messageProjectionRevision: number;
  messageProjectionCacheRevision: number;
  transcriptSignature: string;
  loadedEntries: unknown[];
  entryWindowStart: number;
  entryWindowTotal: number;
  detachedEntryWindow: unknown;
  transcriptWindowStart: number | undefined;
  transcriptFollowBottom: boolean;
  transcriptRestore: unknown;
  entriesLoading: boolean;
  readonly liveActivity: Map<string, { readonly status?: string }>;
  readonly transcriptMetrics: Map<string, number>;
}

export interface SessionControllerStore<TController, TTarget = unknown> {
  activate(id: string, target?: TTarget): TController | undefined;
  evict(id: string): TController | undefined;
  get(id: string): TController | undefined;
  activeId(): string | undefined;
  values(): readonly TController[];
}

export interface SessionStateStore {
  get(id: string, allowActiveEviction?: boolean): SessionState | undefined;
  activate(id: string): SessionState | undefined;
  peek(id: string): SessionState | undefined;
  has(id: string): boolean;
  size(): number;
  values(): readonly SessionState[];
}

export const MAX_SESSION_STATES: number;
export function createSessionState(id: string): SessionState;
export function sessionHasPendingWork(session: SessionState): boolean;
export function sessionIndicator(session: SessionState): {
  readonly unread: number;
  readonly running: boolean;
  readonly error: boolean;
};
export function markSessionRead(session: SessionState): void;
export function createSessionStateStore(
  limit?: number,
  onEvict?: (session: SessionState) => void,
): SessionStateStore;
export function createSessionControllerStore<TController, TTarget = unknown>(
  createController: (id: string) => TController | undefined,
): SessionControllerStore<TController, TTarget>;
