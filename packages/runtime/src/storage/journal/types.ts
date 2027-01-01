import type { HistoryPosition } from "../../sessions/history-page.ts";
import { type SessionCatalogPosition } from "../session-catalog.ts";
import type { SessionFolder } from "../session-home.ts";
import type {
  SessionCatalogQuery,
  SessionMetadataValues,
} from "../../../../protocol/src/session-catalog.ts";
import { type ChildAdmissionRecord, type ChildStoreCommand } from "../child-work.ts";
import { type CompactionCommand } from "../compaction.ts";
import { type GrantStoreCommand } from "../../permissions/grants.ts";
import type { ProfileAdmissionSnapshot } from "../../profiles/drafts/types.ts";
import type { SkillSettingsSnapshot } from "../../skills/settings.ts";
import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { ControlValue } from "../../../../protocol/src/session-contract.ts";
import { type SessionFilter } from "../session-filter-pages.ts";
import {
  type ConversationCutRequest,
  type ConversationRecordKind,
  type ConversationScope,
  type ConversationWrite,
} from "../conversation.ts";
import type { linkHandoff, ConversationForkInput } from "../conversation-fork.ts";
import type { ConversationImportInput } from "../session-pack.ts";

export interface RecordedSessionSummary {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly completion: "completed" | "incomplete" | "unavailable";
}

export type EffectOutcome = "completed" | "failed" | "cancelled";

/** Largest batch of submissions or sessions one discovery call may return. */
export const MAX_JOURNAL_DISCOVERY_RESULTS = 64;

export type RecoveryState = "pending" | "outcome-unknown" | "completed" | "terminal";

export interface JournalDiscoverySubmission {
  readonly scope: JournalScope;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
}

export interface JournalDiscoveryBatch {
  readonly submissions: readonly JournalDiscoverySubmission[];
  readonly truncated: boolean;
}

interface JournalSubmissionPageRowRead {
  readonly clientId: string;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
}

export interface JournalSubmissionPageRead {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string | null;
  readonly sequenceCut: string;
  readonly afterSequence: string | null;
  readonly submissions: readonly JournalSubmissionPageRowRead[];
}

export interface JournalSessionDiscoveryScope {
  readonly runtimeId: string;
  readonly historyId: string;
  /** null reads this private runtime owner's history across client instances. */
  readonly clientId: string | null;
}

export interface JournalSessionDiscoveryBatch {
  readonly sessions: readonly EventHistoryIdentity[];
  readonly truncated: boolean;
}

export interface JournalSessionPageRead extends JournalSessionDiscoveryBatch {
  readonly sequenceCut: string;
}

export interface JournalScope {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
}

export interface AdmissionMetadata {
  readonly admissionSequence: string;
  readonly completion: "completed" | "incomplete" | "unavailable";
  readonly profileId?: string;
}

export interface JournalBuild {
  readonly nodeVersion: string;
  readonly sqliteVersion: string;
  readonly sqliteSourceId: string;
  readonly journalMode: "wal";
}

export interface JournalEffect {
  readonly effectId: string;
  readonly operationDigest: string;
  readonly intentSequence: string;
  readonly resultSequence: string | null;
  readonly outcome: EffectOutcome | null;
  readonly recovery: "outcome-unknown" | EffectOutcome;
}

export type JournalQueueState =
  | "queued"
  | "running"
  | "removed"
  | "suspended"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * Enqueues retain resolved settings, Skill snapshots and execution policy for manual Resume.
 * Auth settings contain credential references only, never credential bytes. Missing snapshots
 * refuse Resume; recovery never resolves replacement settings or automatically replays effects.
 */
export interface JournalFrozenSelection {
  readonly profile: ProfileAdmissionSnapshot;
  readonly skillSettingsSnapshot?: SkillSettingsSnapshot;
  readonly execution?: ControlValue;
}

/** Profile revisions are separate from account/workspace/generation references to avoid id collisions. */
export interface JournalEnqueue {
  readonly profileId: string;
  readonly message: ControlValue;
  readonly selectionRevision: string;
  readonly references: Readonly<Record<string, string>>;
  readonly profileRevisions?: Readonly<Record<string, string>>;
  readonly frozenSelection?: JournalFrozenSelection;
  readonly child?: ChildAdmissionRecord;
}

export interface JournalQueueReceipt {
  readonly scope: JournalScope;
  readonly admissionSequence: string;
  readonly state: JournalQueueState;
  readonly version: string;
  readonly enqueue: JournalEnqueue;
  readonly terminalSequence: string | null;
}

export interface JournalApprovalReceipt {
  readonly scope: JournalScope;
  readonly admissionSequence: string;
  readonly approvalId: string;
  readonly targetDigest: string;
  readonly decision: "approved" | "denied" | "cancelled";
  readonly sequence: string;
}

export interface JournalSubmission {
  readonly scope: JournalScope;
  readonly payloadDigest: string;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
  readonly effects: readonly JournalEffect[];
  readonly queue?: JournalQueueReceipt;
}

export interface ConversationCompletion {
  readonly completed: boolean;
}

export interface JournalTransition {
  readonly created: boolean;
  readonly sequence: string;
  readonly submission: JournalSubmission;
  readonly effect?: JournalEffect;
}

export type JournalConflictName =
  | "JournalConflictError"
  | "JournalHistoryIncompleteError"
  | "JournalAccountMismatchError";

export type JournalCommand =
  | {
      readonly type: "session-metadata-read";
      readonly scope: JournalSessionDiscoveryScope;
      readonly identity: EventHistoryIdentity;
    }
  | {
      readonly type: "session-catalog-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly query: SessionCatalogQuery;
      readonly position: SessionCatalogPosition | null;
      readonly folder: string | null;
    }
  | {
      readonly type: "session-metadata-update";
      readonly scope: JournalSessionDiscoveryScope;
      readonly identity: EventHistoryIdentity;
      readonly expectedRevision: string;
      readonly values: SessionMetadataValues;
    }
  | { readonly type: "child-store"; readonly command: ChildStoreCommand }
  | { readonly type: "grant-store"; readonly command: GrantStoreCommand }
  | {
      readonly type: "latest-admission";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
    }
  | {
      readonly type: "session-filter-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly filter: SessionFilter;
      readonly sequenceCut: string | null;
      readonly afterSessionId: string | null;
    }
  | {
      readonly type: "conversation-admissions-page";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
      readonly sequenceCut: string | null;
      readonly afterSequence: string | null;
    }
  | {
      readonly type: "conversation-text-page";
      readonly scope: ConversationScope;
      readonly sequenceCut: string | null;
      readonly afterSequence: string;
      readonly offset: number;
    }
  | {
      readonly type: "session-home-record";
      readonly identity: EventHistoryIdentity;
      readonly homeProfileId: string;
    }
  | { readonly type: "session-home-read"; readonly identity: EventHistoryIdentity }
  | { readonly type: "session-state-read"; readonly identity: EventHistoryIdentity }
  | {
      readonly type: "session-state-write";
      readonly identity: EventHistoryIdentity;
      readonly homeProfileId: string;
      readonly stateJson: string;
    }
  | {
      readonly type: "session-home-latest";
      readonly scope: { readonly runtimeId: string; readonly historyId: string };
      readonly profileId: string;
      readonly folder: SessionFolder | null;
    }
  | {
      readonly type: "session-home-private";
      readonly scope: { readonly runtimeId: string; readonly historyId: string };
      readonly folder: SessionFolder;
    }
  | {
      readonly type: "session-private-all";
      readonly scope: { readonly runtimeId: string; readonly historyId: string };
    }
  | {
      readonly type: "session-home-client";
      readonly scope: { readonly runtimeId: string; readonly historyId: string };
      readonly clientId: string;
      readonly directory: string;
    }
  | {
      readonly type: "session-search-sessions";
      readonly scope: { readonly runtimeId: string; readonly historyId: string };
      readonly profileId: string;
      readonly limit: number;
    }
  | {
      readonly type: "session-search-records";
      readonly scope: { readonly runtimeId: string; readonly historyId: string };
      readonly profileId: string;
      readonly sessionId: string;
      readonly limit: number;
    }
  | { readonly type: "conversation-fork"; readonly input: ConversationForkInput }
  | { readonly type: "conversation-fork-links" }
  | {
      readonly type: "session-pack-read";
      readonly identity: EventHistoryIdentity;
      readonly profileId: string;
    }
  | {
      readonly type: "session-pack-existing";
      readonly identity: Pick<EventHistoryIdentity, "runtimeId" | "historyId">;
      readonly sourceSessionId: string;
    }
  | { readonly type: "session-pack-import"; readonly input: ConversationImportInput }
  | { readonly type: "session-delete"; readonly identity: EventHistoryIdentity }
  | { readonly type: "context-blocks"; readonly identity: EventHistoryIdentity }
  | {
      readonly type: "context-stamp-request";
      readonly identity: EventHistoryIdentity;
      readonly nowMs: number | null;
    }
  | {
      readonly type: "context-drop";
      readonly identity: EventHistoryIdentity;
      readonly turnId: string | null;
    }
  | {
      readonly type: "conversation-handoff-link";
      readonly input: Parameters<typeof linkHandoff>[1];
    }
  | {
      readonly type: "conversation-history-page";
      readonly identity: EventHistoryIdentity;
      readonly profileId: string;
      readonly before: HistoryPosition | null;
      readonly limit: number;
      readonly beforeMessageId?: string;
    }
  | {
      readonly type: "conversation-message-search-page";
      readonly scope: JournalSessionDiscoveryScope;
      /** Ids of sessions whose messages are left out. */
      readonly without: readonly string[];
      readonly query: string;
      readonly sequenceCut: string | null;
      readonly afterSequence: string | null;
    }
  | {
      readonly type: "admit";
      readonly scope: JournalScope;
      readonly payloadDigest: string;
      readonly enqueue?: JournalEnqueue;
    }
  | { readonly type: "queue-read"; readonly scope: JournalScope }
  | { readonly type: "approval-read"; readonly scope: JournalScope }
  | {
      readonly type: "queue-page";
      readonly runtimeId: string;
      readonly historyId: string;
      readonly afterSequence: string;
    }
  | {
      readonly type: "queue-transition";
      readonly scope: JournalScope;
      readonly expectedVersion: string;
      readonly state: JournalQueueState;
      readonly revalidated: boolean;
    }
  | {
      readonly type: "approval-decision";
      readonly scope: JournalScope;
      readonly approvalId: string;
      readonly targetDigest: string;
      readonly decision: JournalApprovalReceipt["decision"];
    }
  | {
      readonly type: "intent";
      readonly scope: JournalScope;
      readonly effectId: string;
      readonly operationDigest: string;
    }
  | {
      readonly type: "result";
      readonly scope: JournalScope;
      readonly effectId: string;
      readonly outcome: EffectOutcome;
    }
  | {
      readonly type: "user-read";
      readonly identity: EventHistoryIdentity;
      readonly submissionId: string;
    }
  | { readonly type: "read"; readonly scope: JournalScope }
  | { readonly type: "admission-metadata"; readonly scope: ConversationScope }
  | {
      readonly type: "discover";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
    }
  | {
      readonly type: "journal-submission-page";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
      readonly sequenceCut: string | null;
      readonly afterSequence: string | null;
    }
  | { readonly type: "discover-sessions"; readonly scope: JournalSessionDiscoveryScope }
  | {
      readonly type: "discover-sessions-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly sequenceCut: string | null;
      readonly afterSessionId: string | null;
    }
  | { readonly type: "compaction"; readonly command: CompactionCommand }
  | { readonly type: "conversation-append"; readonly write: ConversationWrite }
  | {
      readonly type: "conversation-complete";
      readonly scope: ConversationScope;
      readonly interruptedEffectId?: string;
      readonly acceptUnknown?: boolean;
    }
  | { readonly type: "conversation-read-assistant-text"; readonly scope: ConversationScope }
  | { readonly type: "conversation-read-segments"; readonly scope: ConversationScope }
  | { readonly type: "conversation-capture-cut"; readonly request: ConversationCutRequest }
  | {
      readonly type: "conversation-read-cut";
      readonly scope: ConversationScope;
      readonly requestId: string;
    }
  | { readonly type: "last-sequence" }
  | { readonly type: "close" };

export type JournalRequest = JournalCommand & { readonly id: number };

export type JournalMessage =
  | { readonly kind: "ready"; readonly build: JournalBuild }
  | { readonly kind: "fatal"; readonly error: { readonly name: string; readonly message: string } }
  | {
      readonly kind: "response";
      readonly id: number;
      readonly value?: unknown;
      readonly error?: { readonly name: string; readonly message: string };
    };

export type Database = DatabaseSync;

export interface RawSubmission {
  readonly payload_digest: string;
  readonly admission_sequence: string;
}

export interface RawEffect {
  readonly effect_id: string;
  readonly operation_digest: string;
  readonly intent_sequence: string;
  readonly result_sequence: string | null;
  readonly outcome: EffectOutcome | null;
}

export interface RawDiscoverySubmission {
  readonly client_id: string;
  readonly submission_id: string;
  readonly admission_sequence: string;
  readonly recovery: RecoveryState;
}

export interface RawSequence {
  readonly value: string;
}

export interface RawConversationSubmission {
  readonly profile_id: string;
  readonly admission_sequence: string;
  readonly completed: number;
}

export interface RawConversationRecord {
  readonly sequence: string;
  readonly runtime_id: string;
  readonly history_id: string;
  readonly session_id: string;
  readonly client_id: string;
  readonly profile_id: string;
  readonly submission_id: string;
  readonly record_id: string;
  readonly kind: ConversationRecordKind;
  readonly effect_id: string | null;
  readonly content_json: string;
  readonly provider_id: string | null;
  readonly account_binding_id: string | null;
  readonly opaque_json: string | null;
}

export interface RawConversationSearchMessage {
  readonly session_id: string;
  readonly submission_id: string;
  readonly profile_id: string;
  readonly admission_sequence: string;
  readonly message_sequence: string;
  readonly kind: "user-message" | "assistant-message";
  readonly content_json: string;
}

export interface RawConversationCut {
  readonly provider_id: string;
  readonly account_binding_id: string;
  readonly sequence: string;
  readonly record_sequences_json: string;
}
