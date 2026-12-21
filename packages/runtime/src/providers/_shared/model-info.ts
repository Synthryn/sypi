/** What a provider reported about one selectable model. */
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
  /** USD per million tokens, when the provider publishes prices; `cacheRead` is the cached-input price where one is published. */
  readonly pricing: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number;
  } | null;
  /** ISO date (`YYYY-MM-DD`) the model was released, when a source said. */
  readonly releaseDate?: string;
  /** Set when a source marks the model deprecated. */
  readonly deprecated?: true;
  readonly source: "provider-list" | "built-in";
}
