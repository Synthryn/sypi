/**
 * Portable contracts shared by the package subagent host and its adapter.
 *
 * This module deliberately carries only data and deterministic presentation
 * policy. Process launch, roster files, and credential reads remain host
 * runtime concerns until their owning modules move into the package.
 */
import { getAgentDir } from "../config.ts";
import { resolveEffectiveProfile } from "./profile.ts";
import type { HandoffV1 } from "./subagent-handoff.ts";
import type { ToolsSpec } from "./subagent-roster-policy.ts";

export type { ToolsSpec } from "./subagent-roster-policy.ts";

/** Ordered effort levels, cheapest first. */
export const SUBAGENT_EFFORTS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type SubagentEffortLevel = (typeof SUBAGENT_EFFORTS)[number];

/** Is a value a valid subagent effort level? */
export function isSubagentEffortLevel(value: unknown): value is SubagentEffortLevel {
  return typeof value === "string" && (SUBAGENT_EFFORTS as readonly string[]).includes(value);
}

export interface SubagentFallbackStep {
  model: string;
  provider?: string;
  effort?: SubagentEffortLevel;
}

/** A `provider/model` pair, both parts always present. */
export interface SubagentModelRef {
  readonly provider: string;
  readonly model: string;
}

/** Parse a `provider/model` key into its parts. */
export function parseSubagentModelKey(key: string): SubagentModelRef | undefined {
  const slash = key.indexOf("/");
  return slash <= 0 || slash === key.length - 1
    ? undefined
    : { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

export interface SubagentAgentDef {
  name: string;
  description: string;
  tools?: ToolsSpec;
  spawns?: string[];
  delegate?: boolean;
  /** Bundled roles must finish with the validated structured handoff block. */
  handoffRequired?: boolean;
  model?: string;
  effort?: SubagentEffortLevel;
  fallback?: SubagentFallbackStep[];
  prompt: string;
}

export interface SubagentAgentDefDiagnostic {
  readonly file: string;
  readonly reason: string;
}

export type SubagentStatus = "running" | "needs-approval" | "done" | "failed";

/** Keep a settled agent visible long enough for its result to be noticed. */
export const SUBAGENT_FINISHED_TTL_MS = 60_000;

export interface SubagentAgentRecord {
  id: string;
  name: string;
  task: string;
  /** The child's cwd: a dedicated git worktree when `isolated`, else `repoRoot`. */
  worktree: string;
  /** True when `worktree` is a dedicated git worktree to merge/prune later.
   *  Absent/false ⇒ the agent ran in place — nothing to merge or prune. */
  isolated?: boolean;
  /** The task-board ticket this agent is bound to. A clean `op:merge`
   *  auto-closes it; absent ⇒ nothing to close. */
  ticket?: string;
  status: SubagentStatus;
  /** Rolling 3-5 word present-tense action ("Reading manager.ts"). */
  summary: string;
  startedAt: number;
  /** Wall-clock ms of the child's most recent activity, so the
   *  statusline/widget can distinguish "working" from "stalled". Display-only. */
  lastBeatAt?: number;
  /** Wall-clock ms when the child settled; drives how long a finished row
   *  lingers in the belowEditor widget before it quiets. */
  finishedAt?: number;
  /** Rolling readable activity (recent tool calls / text) fed by the launcher. */
  tail?: string[];
  /** Running count of tool calls the child has made — the widget's live
   *  throughput signal, counted before the tail is capped so it stays accurate. */
  toolCalls?: number;
  /** The child's captured final assistant text (bounded), set on finish. */
  result?: string;
  /** The parsed structured handoff, set on finish when the child's final
   *  text carried a valid `HandoffV1` block; absent ⇒ freeform fallback. */
  handoff?: HandoffV1;
  /** User-controlled live-board position. This is session-local display state,
   *  never an instruction sent to the child or a persisted roster change. */
  displayOrder?: number;
}

export type SubagentAgentSource = "built-in" | "user" | "project";

export interface SubagentMergeResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly noop?: boolean;
}

export interface SubagentChildUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly provider?: string;
  readonly model?: string;
  /** Provider-reported billed cost for this completed assistant message. */
  readonly costUsd?: number;
}

export interface SubagentUsageAccount {
  observe(usage: SubagentChildUsage): void;
  end(): void;
}

export interface SubagentUsageReporter {
  begin(agent: string, model: string): SubagentUsageAccount;
}

/** A resolved effective profile without exposing profile store/path internals. */
export interface SubagentProfile {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly style?: SubagentStyle;
  /** Main-agent tool ceiling from the effective profile, when explicitly set. */
  readonly tools?: readonly string[];
  /** Additional profile-owned ceiling applied to every newly launched child. */
  readonly subagentTools?: readonly string[];
}

/** The child-prompt style subset shared across the package/host boundary. */
export interface SubagentStyle {
  readonly terseOutput?: boolean;
  readonly minimalSolution?: boolean;
}

function readSubagentStyle(body: Readonly<Record<string, unknown>>): SubagentStyle | undefined {
  const raw = body["style"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const style = raw as Readonly<Record<string, unknown>>;
  const terseOutput = style["terseOutput"];
  const minimalSolution = style["minimalSolution"];
  if (typeof terseOutput !== "boolean" && typeof minimalSolution !== "boolean") return undefined;
  return {
    ...(typeof terseOutput === "boolean" ? { terseOutput } : {}),
    ...(typeof minimalSolution === "boolean" ? { minimalSolution } : {}),
  };
}

function readToolNames(
  body: Readonly<Record<string, unknown>>,
  field: "tools" | "subagentTools",
): readonly string[] | undefined {
  const raw = body[field];
  if (!Array.isArray(raw))
    return Object.hasOwn(body, field) && field === "subagentTools" ? [] : undefined;
  return [
    ...new Set(
      raw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ""),
    ),
  ];
}

/** Project the effective package profile onto the child-runtime contract. */
export function toSubagentProfile(profile: {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
}): SubagentProfile {
  const style = readSubagentStyle(profile.body);
  const tools = readToolNames(profile.body, "tools");
  const subagentTools = readToolNames(profile.body, "subagentTools");
  return {
    ...profile,
    ...(style === undefined ? {} : { style }),
    ...(tools === undefined ? {} : { tools }),
    ...(subagentTools === undefined ? {} : { subagentTools }),
  };
}

/** Resolve the profile through the package's trust-aware state policy. */
export function resolveSubagentProfile(cwd: string, projectTrusted = false): SubagentProfile {
  return toSubagentProfile(
    resolveEffectiveProfile({ cwd, agentDir: getAgentDir(), projectTrusted }),
  );
}

/** A concise, non-probing message for a model absent from the active runtime catalog. */
export function describeSubagentCatalogMiss(reference: string): string {
  return `model "${reference}" not found in the shipped snapshot`;
}

export type SubagentAuthMap = Record<string, unknown>;

export interface SubagentRoleConfig {
  description: string;
  model: SubagentFallbackStep;
  fallback: SubagentFallbackStep[];
  tools: string[];
  hard: boolean;
  customModels: string[];
}

export type SubagentRoleId = "scout" | "builder" | "specialist" | "generalist" | "orchestrator";
