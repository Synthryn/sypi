import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export declare const MINIMAX_PROVIDER: "minimax";
export declare function registerMinimaxProvider(pi: ExtensionAPI): void;
export default function minimaxProvider(pi: ExtensionAPI): void;

export declare function formatStatus(
  status: Awaited<ReturnType<ExtensionContext["providerAuth"]>> extends infer Result
    ? Result extends { readonly status: infer Status }
      ? Status
      : never
    : never,
): string;
