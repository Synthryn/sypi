/**
 * Portable contracts shared by the package subagent host and its adapter.
 *
 * This module deliberately carries only data and deterministic presentation
 * policy. Process launch, roster files, and credential reads remain host
 * runtime concerns until their owning modules move into the package.
 */
import { getAgentDir } from "../config.ts";
import { resolveEffectiveProfile } from "./profile.ts";
import type { ToolsSpec } from "./subagent-roster-policy.ts";

export type { ToolsSpec } from "./subagent-roster-policy.ts";

export type SubagentEffortLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface SubagentFallbackStep {
  model: string;
  provider?: string;
  effort?: SubagentEffortLevel;
}

export interface SubagentAgentDef {
  name: string;
  description: string;
  tools?: ToolsSpec;
  spawns?: string[];
  delegate?: boolean;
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
  worktree: string;
  isolated?: boolean;
  ticket?: string;
  status: SubagentStatus;
  summary: string;
  startedAt: number;
  lastBeatAt?: number;
  finishedAt?: number;
  tail?: string[];
  toolCalls?: number;
  result?: string;
}

export type SubagentAgentSource = "built-in" | "user" | "project";

export interface SubagentChildMessage {
  readonly type: "sypi.msg";
  readonly id: string;
  readonly kind: "progress" | "question" | "confirm";
  readonly text: string;
}

export type SubagentPermDecision = "allow" | "deny";

export interface SubagentPermQuery {
  readonly tool: string;
  readonly command?: string;
  readonly path?: string;
}

export interface SubagentChildOutcome {
  readonly ok: boolean;
  readonly result?: string;
  readonly tokens?: number;
}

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
}

export interface SubagentUsageAccount {
  observe(usage: SubagentChildUsage): void;
  end(): void;
}

export interface SubagentUsageReporter {
  begin(agent: string, model: string): SubagentUsageAccount;
}

export interface SubagentQuestionChannel {
  ask(
    text: string,
    signal?: AbortSignal,
  ): Promise<{ readonly resolved: boolean; readonly answer: string }>;
  drain?(): string[];
}

/** A resolved effective profile without exposing profile store/path internals. */
export interface SubagentProfile {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly style?: SubagentStyle;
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

/** Project the effective package profile onto the child-runtime contract. */
export function toSubagentProfile(profile: {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
}): SubagentProfile {
  const style = readSubagentStyle(profile.body);
  return { ...profile, ...(style === undefined ? {} : { style }) };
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

export type SubagentRoleId =
  | "general"
  | "orchestrator"
  | "planner"
  | "execution"
  | "deep-frontend"
  | "deep-backend"
  | "reviewer"
  | "quick"
  | "bulk"
  | "codebase-search"
  | "repo-analyst"
  | "docs-research"
  | "debug-oracle"
  | "git-glue";
