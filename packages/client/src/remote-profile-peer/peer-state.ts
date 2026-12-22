import type { McpContextRequest } from "../../../protocol/src/mcp-context.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { PrivateNextDestination } from "../../../protocol/src/provider-destination.ts";
import { parseSavedSidebarProducer } from "../../../runtime/src/profiles/drafts/saved-sidebar.ts";
import {
  type PrivateSavedSidebarRead,
  type PrivateProfileEditorState,
} from "../../../runtime/src/profiles/drafts/types.ts";
import type { ResolvedProfile } from "../../../runtime/src/profiles/resolve.ts";
import type { PeerContext } from "./peer-context.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

export interface CachedProfileView {
  readonly resolved: ResolvedProfile;
  readonly authReferencesSourceKind: "follow" | "snapshot" | "none";
  readonly authReferencesFollowSourceId: string | undefined;
  readonly sourceKind: "follow" | "snapshot" | "none";
  readonly followSourceId: string | undefined;
  readonly pluginConfigurationSourceKind: "follow" | "snapshot" | "none";
  readonly pluginConfigurationFollowSourceId: string | undefined;
  readonly instructionsSourceKind: "follow" | "snapshot" | "none";
  readonly instructionsFollowSourceId: string | undefined;
  readonly contextSourceKind?: "follow" | "snapshot" | "none";
  readonly contextFollowSourceId?: string;
  readonly skillsSourceKind?: "follow" | "snapshot" | "none";
  readonly skillsFollowSourceId?: string;
  readonly draftName: string;
  readonly hasUnsavedChanges: boolean;
  readonly nextDestination: PrivateNextDestination | null;
}

export interface SavedDemand {
  readonly owner: Readonly<{ runtimeId: string; profileId: string }>;
  readonly waiters: Set<{ settle: (cause?: unknown) => void }>;
  isCurrent?: () => boolean;
}

export function settleSavedDemand(demand: SavedDemand, cause?: unknown): void {
  const waiters = Array.from(demand.waiters);
  for (const waiter of waiters) waiter.settle(cause);
}

export class StaleProfileReply extends Error {
  readonly status = "stale";
  constructor() {
    super("profile reply superseded; explicit readback required");
  }
}

export function installPeerState(ctx: PeerContext): void {
  ctx.invalidateSaved = invalidateSaved;
  ctx.announceSaved = announceSaved;

  const views = new Map<string, CachedProfileView>();
  ctx.views = views;
  const mcpContextRequests = new Map<string, McpContextRequest>();
  ctx.mcpContextRequests = mcpContextRequests;
  const selectionTokens = new Map<string, string>();
  ctx.selectionTokens = selectionTokens;
  const commandIds = new Map<string, string>();
  ctx.commandIds = commandIds;
  ctx.profiles = Object.freeze([]);
  const skillsWriteGenerations = new Map<string, number>();
  ctx.skillsWriteGenerations = skillsWriteGenerations;
  ctx.requestNumber = 0;

  ctx.selectionGeneration = 0;
  ctx.workspaceIssued = 0;

  const editorStates = new Map<string, PrivateProfileEditorState>();
  ctx.editorStates = editorStates;
  const issued = new Map<string, number>();
  ctx.issued = issued;
  const epochs = new Map<string, number>();
  ctx.epochs = epochs;
  const summaryCuts = new WeakMap<
    object,
    {
      readonly issued: ReadonlyMap<string, number>;
      readonly sequence: number;
      readonly epoch: number;
    }
  >();
  ctx.summaryCuts = summaryCuts;
  const summaryVersions = new Map<string, number>();
  ctx.summaryVersions = summaryVersions;
  const replyFences = new WeakMap<
    object,
    {
      readonly profileId: string;
      readonly sequence: number | undefined;
      readonly epoch: number;
      readonly profileEpoch: number;
      readonly workspaceSequence?: number;
    }
  >();
  ctx.replyFences = replyFences;
  ctx.peerEpoch = 0;
  ctx.disconnected = false;
  ctx.savedGeneration = 0;

  ctx.bootstrapOverflow = false;
  const deferredSavedNotices = new Map<string, number>();
  ctx.deferredSavedNotices = deferredSavedNotices;
  const savedSidebar = new Map<string, PrivateSavedSidebarRead>();
  ctx.savedSidebar = savedSidebar;
  const savedListeners = new Set<() => void>();
  ctx.savedListeners = savedListeners;
  const savedCuts = new WeakMap<object, { generation: number; order: number }>();
  ctx.savedCuts = savedCuts;
  ctx.savedReadOrder = 0;
  ctx.savedDemandGeneration = 0;
  ctx.foregroundPending = 0;

  function invalidateSaved(): void {
    ctx.savedGeneration++;
    savedSidebar.clear();
  }
  function announceSaved(): void {
    const listeners = Array.from(savedListeners);
    for (const listener of listeners) {
      try {
        const result: unknown = listener();
        if (
          result !== null &&
          (typeof result === "object" || typeof result === "function") &&
          "then" in result
        )
          void Promise.resolve(result).catch(() => {
            savedListeners.delete(listener);
          });
      } catch {
        savedListeners.delete(listener);
      }
    }
  }
  const removeSavedFrameListener = ctx.connection.onFrame((frame) => {
    if (ctx.disconnected) return;
    try {
      const envelope = parseRpcEnvelope(frame);
      if (
        envelope.kind !== "notification" ||
        envelope.method !== "runtime.profile.saved.changed" ||
        !isRecord(envelope.params) ||
        Object.keys(envelope.params).length !== 1 ||
        Buffer.byteLength(JSON.stringify(envelope.params), "utf8") > 128
      )
        return;
      const producer = parseSavedSidebarProducer(envelope.params["producer"]);
      if (!producer) return;
      if (!ctx.savedProducer) {
        if (!deferredSavedNotices.has(producer.epoch) && deferredSavedNotices.size >= 4) {
          ctx.bootstrapOverflow = true;
          return;
        }
        deferredSavedNotices.set(
          producer.epoch,
          Math.max(deferredSavedNotices.get(producer.epoch) ?? 0, producer.sequence),
        );
        return;
      }
      if (
        producer.epoch !== ctx.savedProducer.epoch ||
        producer.sequence <= ctx.savedProducer.sequence
      )
        return;
      ctx.savedProducer = producer;
      invalidateSaved();
      announceSaved();
    } catch {
      /* Invalid notification frames never establish producer authority. */
    }
  });
  const observeClose = ctx.connection.onClose ?? ctx.connection.onDisconnect;
  observeClose?.(() => {
    ctx.disconnected = true;
    ctx.savedReadOrder++;
    if (ctx.savedDemand) settleSavedDemand(ctx.savedDemand, new StaleProfileReply());
    ctx.savedDemand = undefined;
    if (ctx.savedActive) settleSavedDemand(ctx.savedActive, new StaleProfileReply());
    removeSavedFrameListener();
    invalidateSaved();
    savedListeners.clear();
    ctx.savedProducer = undefined;
    deferredSavedNotices.clear();
    ctx.peerEpoch++;
    views.clear();
    editorStates.clear();
  });
}
