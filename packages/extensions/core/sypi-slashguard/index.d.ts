import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

export declare const BUILTIN_COMMANDS: readonly string[];
export declare function parseSlashCommand(raw: string): string | undefined;
export declare function isKnownCommand(name: string, commandNames: readonly string[]): boolean;
export declare function levenshtein(a: string, b: string): number;
export declare function suggestCommand(
  name: string,
  candidates: readonly string[],
): string | undefined;
export default function slashguard(api: ExtensionAPI): void;
