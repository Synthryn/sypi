import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface TrackerConfig {
  backend: string;
  repo: string;
  readOnly: boolean;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type TrackerExec = (
  command: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
) => Promise<RunResult>;

export const READ_OPS: readonly ["search", "get_issue"];
export const WRITE_OPS: readonly ["create_issue", "update_issue", "transition", "comment"];
export const MAX_RESULT_CHARS: number;
export function boundText(text: string): string;
export function normalizeTrackerConfig(raw: unknown): TrackerConfig;
export function readTrackerConfig(ctx: Pick<ExtensionContext, "readScopedSettings">): TrackerConfig;
export function normalizeIssueId(id: string): string;
export function ghSearchArgs(query: string, limit: number, repo?: string): string[];
export function ghViewArgs(id: string, repo?: string): string[];
export function ghCreateArgs(input: { title: string; body?: string }, repo?: string): string[];
export function ghEditArgs(
  id: string,
  patch: { title?: string; body?: string },
  repo?: string,
): string[];
export function ghTransitionArgs(id: string, state: string, repo?: string): string[];
export function ghCommentArgs(id: string, body: string, repo?: string): string[];
export function describeGhFailure(result: RunResult): string;
export function renderIssueList(stdout: string): string;
export function renderIssue(stdout: string): string;
export function trackerExec(api: ExtensionAPI): TrackerExec;
export function setup(api: ExtensionAPI, options?: { exec?: TrackerExec }): void;
export default function tracker(api: ExtensionAPI): void;
