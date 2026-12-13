import type {
  EventHistoryIdentity,
  EventProjection,
} from "../../../../protocol/src/event-contract.ts";
import type { ProfileDefinition } from "../../profiles/resolve.ts";
import type { SessionState } from "../../sessions/session-state.ts";
import type { JournalScope } from "../../storage/journal.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileSelected,
  ManagedFileWriteApprovalRequest,
} from "../../tools/managed-files/types.ts";
import type {
  PrivateRuntimeApprovalOperation,
  PrivateRuntimeApprovalPrincipal,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeProvider,
  RuntimeExecution,
} from "./types.ts";

export const CLIENT_ID = "private-user";
export const HISTORY_ID = "private-history-v1";
export const MAX_HISTORY_ENTRIES = 32;
export const MAX_HISTORY_TEXT = 262_144;

export interface McpContextOperationOwner {
  readonly connectionId: string;
  readonly profileId: string;
  readonly controller: AbortController;
  readonly scope: JournalScope;
}

export interface SessionContext {
  profile: ProfileDefinition;
  readonly identity: EventHistoryIdentity;
  readonly selectionExecution: RuntimeExecution;
  snapshotFrame: Uint8Array;
  execution: RuntimeExecution;
  readyId: string;
  readonly frames: Uint8Array[];
  projection: EventProjection;
  /** What this session owns apart from its home profile; see `SessionState`. */
  state: SessionState;
}

/** A map that reports every change, so idle shutdown re-judges when approvals come and go. */
export class ChangeNotifyingMap<K, V> extends Map<K, V> {
  readonly #changed: () => void;
  constructor(changed: () => void) {
    super();
    this.#changed = changed;
  }
  override set(key: K, value: V): this {
    super.set(key, value);
    this.#changed();
    return this;
  }
  override delete(key: K): boolean {
    const removed = super.delete(key);
    this.#changed();
    return removed;
  }
}

export interface PendingApproval {
  readonly request: RuntimeApprovalRequest;
  readonly replacementDigest: string;
  /** The folder of the run that asked, which the request's configured grants are resolved in. */
  readonly folder: string;
  readonly resolve: (value: ManagedFileApprovalDecision | undefined) => void;
}

export interface PendingCommandApproval {
  readonly request: PrivateRuntimeCommandApproval;
  /** The isolated agent's copy the command runs in; kept off the client-visible request. */
  readonly isolatedRoot?: string;
  /** The folder of the run that asked. */
  readonly folder: string;
  readonly resolve: (value: {
    readonly status: "approved" | "denied";
    readonly binding: string;
  }) => void;
}

export interface RuntimeApprovalRequest {
  readonly operation: PrivateRuntimeApprovalOperation;
  readonly principal: PrivateRuntimeApprovalPrincipal;
  readonly target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest;
}

export interface ManagedFileApprovalDecision {
  readonly approvalId: string;
  readonly approvalBinding: string;
  readonly selected?: ManagedFileSelected;
}

export interface PrivateRuntimeStopTarget {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: RuntimeExecution;
}

export interface ActiveTurn extends PrivateRuntimeStopTarget {
  readonly controller: AbortController;
  readonly connectionId: string;
  readonly sendFrame: (frame: Uint8Array) => boolean;
  readonly session: SessionContext;
  readonly provider: PrivateRuntimeProvider;
}
