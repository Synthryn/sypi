export interface CompactionContext {
  compact(options?: { readonly customInstructions?: string }): void;
}

export interface CompactionExtensionApi {
  registerTool(definition: unknown): void;
}

export function summarizeFromHere(ctx: CompactionContext, customInstructions?: string): void;

export default function compactionExtension(api: CompactionExtensionApi): void;
