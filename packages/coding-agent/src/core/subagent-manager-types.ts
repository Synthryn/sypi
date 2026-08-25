import type {
  SubagentAgentDef,
  SubagentAgentRecord,
  SubagentMergeResult,
} from "./subagent-facade.ts";
import type { ChildControl, ChildMessage, PermDecision, PermQuery } from "./subagent-channel.ts";

export interface AgentActivitySnapshot {
  readonly current: readonly SubagentAgentRecord[];
  readonly active: readonly SubagentAgentRecord[];
  readonly timeline: readonly SubagentAgentRecord[];
}

export function isActiveAgent(record: SubagentAgentRecord): boolean {
  return record.status === "running" || record.status === "needs-approval";
}

export interface AgentHandle {
  wait: Promise<{ ok: boolean; result?: string }>;
  cancel: () => void;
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
  readonly onChange: (records: readonly SubagentAgentRecord[]) => void;
  readonly onPermissionRequest?: (
    record: SubagentAgentRecord,
    query: PermQuery,
  ) => Promise<PermDecision>;
  readonly onMessage?: (
    record: SubagentAgentRecord,
    message: ChildMessage,
  ) => Promise<string | void> | string | void;
  readonly maxConcurrent?: DynamicSetting<number>;
  readonly shutdownWaitMs?: DynamicSetting<number>;
  readonly preserveCancelledWorktrees?: DynamicSetting<boolean>;
  readonly activityTailLines?: DynamicSetting<number>;
}

export function renderPill(records: readonly SubagentAgentRecord[]): string | undefined {
  const active = records.filter(isActiveAgent);
  if (active.length === 0) return undefined;
  const glyph = active.some((record) => record.status === "needs-approval") ? "" : "";
  return `${glyph} ${active.length} agent${active.length === 1 ? "" : "s"}`;
}
