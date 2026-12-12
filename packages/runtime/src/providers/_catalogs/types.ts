import type { ProviderModelInfo } from "../_shared/model-info.ts";

/** Where model facts come from, in cascade order: each field takes the first source that supplies it. */
export const MODEL_SOURCES = ["provider", "models.dev", "pi.dev", "openrouter"] as const;
export type ModelSource = (typeof MODEL_SOURCES)[number];
export type CatalogSource = Exclude<ModelSource, "provider">;

/** Third-party catalogs are off until the person turns them on; the provider's own listing is always used. */
export const DEFAULT_MODEL_SOURCES: readonly ModelSource[] = ["provider"];
/** What the picker's one-step action turns on. */
export const RECOMMENDED_MODEL_SOURCES: readonly ModelSource[] = MODEL_SOURCES;

/**
 * A provider's key in each catalog: omitted = the SyPi provider id, `null` = the catalog does not
 * describe this provider. For `openrouter` the value is the vendor prefix of its model ids.
 */
export type CatalogKeys = Readonly<Partial<Record<CatalogSource, string | null>>>;

export interface ResolveModelsInput {
  readonly providerId: string;
  readonly keys: CatalogKeys | undefined;
  /** The provider's live listing; undefined when it has none or it could not be reached. */
  readonly listed: readonly ProviderModelInfo[] | undefined;
  /** Used only when the listing, the caches and every enabled catalog yield nothing. */
  readonly defaultModel: string;
  readonly sources: readonly ModelSource[];
  /** Offline mode: cached catalogs only, no request. */
  readonly offline: boolean;
  readonly signal?: AbortSignal;
}

export interface ModelCatalogs {
  /**
   * Membership comes from `listed` when present, else the first enabled catalog that has the
   * provider, else `defaultModel`; every field is then filled per field in `sources` order.
   * Answers from the disk cache at once and refreshes a stale catalog in the background; a
   * network or catalog failure never throws.
   */
  resolve(input: ResolveModelsInput): Promise<ProviderModelInfo[]>;
  /** Called after a background refresh changed a cached catalog; returns the unsubscribe. */
  onRefresh(listener: () => void): () => void;
}
