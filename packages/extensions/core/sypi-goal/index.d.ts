import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface GoalConfig {
  readonly maxContinuations: number;
  readonly maxOutputTokens: number;
}

export interface GoalState {
  readonly text: string;
  readonly criteria?: string;
  readonly continuations: number;
  readonly tokenBaseline?: number;
}

export declare const DEFAULT_GOAL_CONFIG: Readonly<GoalConfig>;
export declare function readGoalConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): GoalConfig;
export declare function formatGoal(goal: GoalState): string;
export declare function isGoalEntry(entry: unknown): boolean;
export declare function goalFromEntry(entry: unknown): GoalState | null | undefined;
export declare function setup(api: ExtensionAPI): void;
export default function goal(api: ExtensionAPI): void;
