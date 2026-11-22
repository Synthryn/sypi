import { modelCapabilities } from "../../../../protocol/src/model-controls.ts";

/** What a provider reported (or the built-in table knows) about one selectable model. */
export interface ProviderModelInfo {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  /** null = the provider did not say. */
  readonly tools: boolean | null;
  readonly vision: boolean | null;
  readonly reasoning: {
    readonly efforts: readonly string[];
    readonly thinking: readonly ("on" | "off")[];
  } | null;
  /** USD per million tokens, when the provider publishes prices. */
  readonly pricing: { readonly input: number; readonly output: number } | null;
  readonly source: "provider-list" | "built-in";
}

/** Effort/thinking levels the model controls table allows for a dialect family. */
export function reasoningLevels(family: string, id: string): ProviderModelInfo["reasoning"] {
  const capabilities = modelCapabilities(family, id);
  const efforts = capabilities.efforts ?? [];
  const thinking = capabilities.thinking ?? [];
  return efforts.length === 0 && thinking.length === 0 ? null : { efforts, thinking };
}
