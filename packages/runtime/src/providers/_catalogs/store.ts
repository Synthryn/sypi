import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { record } from "../_shared/limit-windows.ts";
import { cleanBucket, dict, type CatalogBucket, type CatalogData } from "./entry.ts";
import { parseModelsDev, parseOpenRouter, parsePiDev } from "./parse.ts";
import type { CatalogSource } from "./types.ts";

const MiB = 1024 * 1024;
export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
export const FETCH_DEADLINE_MS = 10_000;

interface SourceSpec {
  readonly url: string;
  readonly maxBytes: number;
  readonly parse: (json: unknown) => CatalogData;
}
const SPECS: Record<CatalogSource, SourceSpec> = {
  "models.dev": { url: "https://models.dev/api.json", maxBytes: 16 * MiB, parse: parseModelsDev },
  "pi.dev": { url: "https://pi.dev/api/models", maxBytes: 4 * MiB, parse: parsePiDev },
  openrouter: {
    url: "https://openrouter.ai/api/v1/models",
    maxBytes: 4 * MiB,
    parse: parseOpenRouter,
  },
};

export interface CachedCatalog {
  readonly fetchedAt: number;
  readonly etag?: string;
  readonly data: CatalogData;
}

/** Reads the body, giving up as soon as it passes the cap. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (Number(response.headers.get("content-length")) > maxBytes)
    throw new Error("catalog too large");
  if (response.body === null) throw new Error("catalog has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("catalog too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The cache holds what the parsers produced, so reading it back re-runs the same limits. */
function reviveCache(value: unknown): CachedCatalog | undefined {
  const envelope = record(value);
  const top = record(envelope?.["data"]);
  if (envelope?.["version"] !== 1 || typeof envelope["fetchedAt"] !== "number" || top === undefined)
    return undefined;
  const data = dict<CatalogBucket>();
  for (const [key, models] of Object.entries(top)) {
    const bucket = cleanBucket(Object.entries(record(models) ?? {}), (raw) => raw);
    if (bucket !== undefined) data[key] = bucket;
  }
  return {
    fetchedAt: envelope["fetchedAt"],
    ...(typeof envelope["etag"] === "string" ? { etag: envelope["etag"] } : {}),
    data,
  };
}

const RETRY_AFTER_FAILURE_MS = 5 * 60_000;

export interface CatalogStore {
  /** The cache (memory, else disk); never touches the network. */
  cached(source: CatalogSource): Promise<CachedCatalog | undefined>;
  /** One download per source at a time; resolves to the new cache, or undefined when the old one stands. */
  refresh(source: CatalogSource, signal?: AbortSignal): Promise<CachedCatalog | undefined>;
}

export function createCatalogStore(options: {
  directory: string;
  fetcher: typeof fetch;
  now: () => number;
  onChanged: () => void;
}): CatalogStore {
  const { directory, fetcher, now } = options;
  const memory = new Map<CatalogSource, CachedCatalog | undefined>();
  const flights = new Map<CatalogSource, Promise<CachedCatalog | undefined>>();
  /** When each source last failed; an unreachable catalog is not retried on every listing. */
  const failedAt = new Map<CatalogSource, number>();
  const fileOf = (source: CatalogSource) => join(directory, `${source}.json`);

  async function cached(source: CatalogSource): Promise<CachedCatalog | undefined> {
    if (memory.has(source)) return memory.get(source);
    let found: CachedCatalog | undefined;
    try {
      found = reviveCache(JSON.parse(await readFile(fileOf(source), "utf8")));
    } catch {
      // Missing or corrupt: treated as no cache, replaced by the next good download.
    }
    if (!memory.has(source)) memory.set(source, found);
    return memory.get(source);
  }

  async function persist(source: CatalogSource, next: CachedCatalog): Promise<void> {
    const temporary = `${fileOf(source)}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, JSON.stringify({ version: 1, ...next }));
      await rename(temporary, fileOf(source));
    } catch {
      // The cache is an optimisation; the in-memory copy still serves this run.
    }
  }

  async function download(
    source: CatalogSource,
    signal?: AbortSignal,
  ): Promise<CachedCatalog | undefined> {
    const spec = SPECS[source];
    const previous = await cached(source);
    try {
      const deadline = AbortSignal.timeout(FETCH_DEADLINE_MS);
      const response = await fetcher(spec.url, {
        headers: {
          accept: "application/json",
          "user-agent": "SyPi",
          ...(previous?.etag === undefined ? {} : { "if-none-match": previous.etag }),
        },
        signal: signal === undefined ? deadline : AbortSignal.any([deadline, signal]),
      });
      let next: CachedCatalog;
      if (response.status === 304 && previous !== undefined) {
        next = { ...previous, fetchedAt: now() };
      } else if (response.ok) {
        const data = spec.parse(JSON.parse(await readCapped(response, spec.maxBytes)));
        const etag = response.headers.get("etag");
        next = { fetchedAt: now(), ...(etag === null ? {} : { etag }), data };
      } else {
        failedAt.set(source, now());
        return undefined;
      }
      await persist(source, next);
      const changed =
        previous !== undefined &&
        next.data !== previous.data &&
        JSON.stringify(next.data) !== JSON.stringify(previous.data);
      memory.set(source, next);
      if (changed) options.onChanged();
      return next;
    } catch {
      // Unreachable, oversized or malformed: the old cache stands. A caller's own cancel is not a failure.
      if (signal?.aborted !== true) failedAt.set(source, now());
      return undefined;
    }
  }

  return {
    cached,
    refresh(source, signal) {
      const failed = failedAt.get(source);
      if (failed !== undefined && now() - failed < RETRY_AFTER_FAILURE_MS)
        return Promise.resolve(undefined);
      let flight = flights.get(source);
      if (flight === undefined) {
        flight = download(source, signal).finally(() => flights.delete(source));
        flights.set(source, flight);
      }
      return flight;
    },
  };
}
