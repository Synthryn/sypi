export interface ModelReference {
  readonly provider: string;
  readonly id: string;
}

export interface ModelRecord extends ModelReference {
  readonly name: string;
  readonly input: readonly string[];
  readonly available: boolean;
}

export interface ModelProvider {
  readonly id: string;
  readonly name: string;
  readonly configured: boolean;
  readonly available: boolean;
  readonly reason: "available" | "unavailable on host" | "configure on host";
  readonly models: readonly ModelRecord[];
}

export interface ModelCatalog {
  readonly sessionId: string;
  readonly active: ModelReference | undefined;
  readonly providers: readonly ModelProvider[];
}

export function normalizeModelCatalog(value: unknown): ModelCatalog;
export function modelKey(provider: string, id: string): string;
export function modelCatalogMatchesSession(catalog: ModelCatalog, sessionId: string): boolean;
export function modelCatalogMatchesActive(catalog: ModelCatalog, active: unknown): boolean;
export function modelInputLabel(input: readonly string[]): string;
export function filterModelCatalog(catalog: ModelCatalog, query: string): readonly ModelProvider[];
export function modelFor(
  catalog: ModelCatalog,
  provider: string,
  id: string,
): ModelRecord | undefined;
