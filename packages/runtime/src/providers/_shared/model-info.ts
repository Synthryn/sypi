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
    /** Token range of the thinking budget, for a model that takes one. */
    readonly budget?: { readonly min: number; readonly max: number };
  } | null;
  /** USD per million tokens, when the provider publishes prices. */
  readonly pricing: { readonly input: number; readonly output: number } | null;
  /** ISO date (`YYYY-MM-DD`) the model was released, when a source said. */
  readonly releaseDate?: string;
  /** Set when a source marks the model deprecated. */
  readonly deprecated?: true;
  readonly source: "provider-list" | "built-in";
}

/** Effort/thinking levels the model controls table allows for a dialect family. */
export function reasoningLevels(family: string, id: string): ProviderModelInfo["reasoning"] {
  const capabilities = modelCapabilities(family, id);
  const efforts = capabilities.efforts ?? [];
  const thinking = capabilities.thinking ?? [];
  const { budget } = capabilities;
  return efforts.length === 0 && thinking.length === 0 && budget === undefined
    ? null
    : { efforts, thinking, ...(budget === undefined ? {} : { budget }) };
}
