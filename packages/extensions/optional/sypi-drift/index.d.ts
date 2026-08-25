import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface DriftConfig {
  readonly classifier: boolean;
  readonly detour: boolean;
  readonly detourThreshold: number;
  readonly night: { readonly start: number; readonly end: number } | false;
  readonly rateLimitMs: number;
}

export interface Candidate {
  readonly label: string;
}
export interface AskDecision {
  readonly needQuestion: boolean;
  readonly question: string;
}
export declare const DEFAULT_DRIFT_CONFIG: Readonly<DriftConfig>;
export declare function readDriftConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): DriftConfig;
export declare function isNight(now: Date, window: DriftConfig["night"]): boolean;
export declare function candidateOp(
  toolName: string,
  input: Record<string, unknown>,
): Candidate | undefined;
export declare function recentContext(ctx: Pick<ExtensionContext, "sessionManager">): string;
export declare function buildPrompt(context: string, candidate: Candidate): string;
export declare function parseDecision(text: unknown): AskDecision | undefined;
export declare class RateLimiter {
  constructor(windowMs: number);
  allow(key: string, now: number): boolean;
  reset(key: string): void;
}
export declare function classifyTool(
  toolName: string,
  input: Record<string, unknown>,
): "increment" | "reset" | "ignore";
export declare class DetourCounter {
  record(toolName: string, input: Record<string, unknown>): "increment" | "reset" | "ignore";
  crossed(threshold: number): boolean;
  readonly value: number;
}
export declare function detourNudge(count: number): string;
export declare function registerDrift(api: ExtensionAPI, now?: () => number): void;
export default function drift(api: ExtensionAPI): void;
