import type { ExtensionAPI, ProviderAuthStatus } from "@synthryn/sypi-coding-agent/extension-api";

export declare const MINIMAX_PROVIDER: "minimax";
export declare function registerMinimaxProvider(api: ExtensionAPI): void;
export default function minimaxProvider(api: ExtensionAPI): void;

export declare function formatStatus(status: ProviderAuthStatus): string;
