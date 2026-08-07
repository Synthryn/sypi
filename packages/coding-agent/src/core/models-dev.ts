/**
 * sypi-coding-agent/core/models-dev — the models.dev public model index as a catalog
 * source. Resolution reads only what {@link refreshModelsDevIndex} last wrote
 * to disk; that refresh is this module's one network-bearing export, taken
 * explicitly at a call site, never in the background. The index is public, so
 * no credential is ever involved.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { getAgentDir, VERSION } from "../config.ts";
import { getSyPiUserAgent } from "../utils/pi-user-agent.ts";

export interface ModelsDevCatalogEntry {
  readonly provider: string;
  readonly id: string;
}

/** How this source is named in a resolution report. */
export const MODELS_DEV_LABEL = "the models.dev index";

/** Where the index lives; the whole catalog is one public unauthenticated file. */
export const MODELS_DEV_ENDPOINT = "https://models.dev/api.json";

/** The refreshed index on disk. */
export function modelsDevIndexPath(): string {
  return join(getAgentDir(), "catalog", "models-dev.json");
}

export class ModelsDevIndexError extends Error {
  public override readonly name = "ModelsDevIndexError";
}

/** The one network step, injectable so a caller — and every test — owns the decision to fetch. */
export type IndexFetch = (endpoint: string) => Promise<unknown>;

const fetchOverHttp: IndexFetch = async (endpoint) => {
  const response = await fetch(endpoint, {
    headers: { "User-Agent": getSyPiUserAgent(VERSION) },
  });
  if (!response.ok) {
    throw new ModelsDevIndexError(`index endpoint answered ${response.status}`);
  }
  return response.json();
};

/**
 * Map the index payload — providers keyed by id, each holding a `models`
 * record — into the entry shape every other catalog source produces. A
 * provider without a readable `models` record is skipped rather than fatal.
 */
export function mapModelsDevIndex(payload: unknown): readonly ModelsDevCatalogEntry[] {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ModelsDevIndexError("index payload is not an object of providers");
  }
  const entries: ModelsDevCatalogEntry[] = [];
  for (const [provider, held] of Object.entries(payload)) {
    if (held === null || typeof held !== "object" || Array.isArray(held)) continue;
    const models = (held as Record<string, unknown>)["models"];
    if (models === null || typeof models !== "object" || Array.isArray(models)) continue;
    for (const id of Object.keys(models)) entries.push({ provider, id });
  }
  return entries;
}

export interface RefreshModelsDevOptions {
  /** Overrides the network step; the default fetches the endpoint over HTTP. */
  readonly fetchIndex?: IndexFetch;
  readonly endpoint?: string;
}

/**
 * Fetch the index and persist it for offline resolution. Returns how many
 * models were written. Nothing else in this module reaches the network.
 */
export async function refreshModelsDevIndex(
  options: RefreshModelsDevOptions = {},
): Promise<number> {
  const fetchIndex = options.fetchIndex ?? fetchOverHttp;
  const entries = mapModelsDevIndex(await fetchIndex(options.endpoint ?? MODELS_DEV_ENDPOINT));
  const path = modelsDevIndexPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(entries));
  return entries.length;
}

const STORED_SCHEMA = Type.Array(Type.Object({ provider: Type.String(), id: Type.String() }));

/** The refreshed index as last written; an unavailable snapshot must be named to callers. */
export function readModelsDevIndex(): readonly ModelsDevCatalogEntry[] {
  const path = modelsDevIndexPath();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ModelsDevIndexError(`refreshed index unreadable at ${path}: ${reason}`);
  }
  if (!Value.Check(STORED_SCHEMA, parsed)) {
    throw new ModelsDevIndexError(`refreshed index has an invalid shape at ${path}`);
  }
  return parsed as Static<typeof STORED_SCHEMA>;
}
