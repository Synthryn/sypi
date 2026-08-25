import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

export interface LoopguardConfig {
  readonly window: number;
  readonly repeatLimit: number;
  readonly budgetUsd?: number;
}

export interface LoopDetector {
  check(signature: string): boolean;
}

export interface SpendMeter {
  spend(
    entries: readonly unknown[],
    isOAuth: (provider: string, modelId: string) => boolean,
  ): number;
}

export declare const DEFAULT_LOOPGUARD_CONFIG: Readonly<LoopguardConfig>;
export declare function hashString(input: string): string;
export declare function toolCallSignature(toolName: string, input: unknown): string;
export declare function createLoopDetector(window: number, repeatLimit: number): LoopDetector;
export declare function readLoopguardConfig(ctx: {
  readScopedSettings(scope: string): unknown;
}): LoopguardConfig;
export declare function loopBlockReason(toolName: string, repeatLimit?: number): string;
export declare function budgetBlockReason(spentUsd: number, capUsd: number): string;
export declare function createSpendMeter(): SpendMeter;
export default function loopguard(api: ExtensionAPI): void;
