import type { ExtensionAPI, ProviderAuthStatus } from "@synthryn/sypi-coding-agent/extension-api";

export declare const MINIMAX_PROVIDER: "minimax";
export declare function registerMinimaxProvider(pi: ExtensionAPI): void;
export default function minimaxProvider(pi: ExtensionAPI): void;

export declare function formatStatus(status: ProviderAuthStatus): string;
