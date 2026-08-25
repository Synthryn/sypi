import type {
  SubagentAgentDef,
  SubagentAgentRecord,
  SubagentMergeResult,
  SubagentStatus,
} from "./subagent-facade.ts";
import type {
  ChildControl,
  ChildMessage,
  ParentCancelMetadata,
  PermDecision,
  PermQuery,
} from "./subagent-channel.ts";
import type { SubagentAgentSnapshot } from "./subagent-snapshots.ts";
import type { SubagentEventDeliveryError } from "./subagent-events.ts";

export interface AgentActivitySnapshot {
  readonly current: readonly SubagentAgentSnapshot[];
  readonly active: readonly SubagentAgentSnapshot[];
  readonly timeline: readonly SubagentAgentSnapshot[];
}

export function isActiveAgent(record: { readonly status: SubagentStatus }): boolean {
  return record.status === "running" || record.status === "needs-approval";
}

export interface AgentHandle {
  wait: Promise<{ ok: boolean; result?: string }>;
  cancel: () => void;
  /**
   * Optional metadata + graceful-signal path. It writes metadata, then sends
   * SIGTERM; it does not wait for a child acknowledgement.
   */
  cancelWithMetadata?: (metadata: ParentCancelMetadata) => void;
  /** @deprecated Use `cancelWithMetadata`; the child is stopped by signal. */
  requestCancel?: (metadata: ParentCancelMetadata) => void;
  reply?: (message: unknown) => void;
}

export type DynamicSetting<T> = T | (() => T);

export interface ManagerDeps {
  readonly repoRoot: string;
  readonly worktreeRoot: string;
  readonly git: (args: readonly string[], cwd: string) => Promise<void>;
  readonly launch: (
    record: SubagentAgentRecord,
    def: SubagentAgentDef,
    onTail: (lines: readonly string[]) => void,
    onControl: (message: ChildControl) => void,
  ) => AgentHandle;
  readonly summarize: (record: SubagentAgentRecord) => Promise<string>;
  readonly now: () => number;
  readonly idFor: (ordinal: number) => string;
  readonly token?: () => string;
  readonly mergeWorktree?: (record: SubagentAgentRecord) => Promise<SubagentMergeResult>;
  readonly pruneWorktree?: (record: SubagentAgentRecord) => Promise<void>;
  readonly onChange: (records: readonly SubagentAgentSnapshot[]) => void;
  readonly onPermissionRequest?: (
    record: SubagentAgentRecord,
    query: PermQuery,
  ) => Promise<PermDecision>;
  readonly onMessage?: (
    record: SubagentAgentRecord,
    message: ChildMessage,
  ) => Promise<string | void> | string | void;
  /** Reports subscriber failures without interrupting lifecycle publication. */
  readonly onDeliveryError?: (failure: SubagentEventDeliveryError) => void;
  readonly maxConcurrent?: DynamicSetting<number>;
  readonly shutdownWaitMs?: DynamicSetting<number>;
  readonly preserveCancelledWorktrees?: DynamicSetting<boolean>;
  readonly activityTailLines?: DynamicSetting<number>;
}

export function renderPill(records: readonly SubagentAgentRecord[]): string | undefined;
export function renderPill(records: readonly SubagentAgentSnapshot[]): string | undefined;
export function renderPill(
  records: readonly { readonly status: SubagentStatus }[],
): string | undefined {
  const active = records.filter(isActiveAgent);
  if (active.length === 0) return undefined;
  const glyph = active.some((record) => record.status === "needs-approval") ? "" : "";
  return `${glyph} ${active.length} agent${active.length === 1 ? "" : "s"}`;
}
