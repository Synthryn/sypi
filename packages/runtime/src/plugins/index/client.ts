import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { CatalogEntry, PackageCatalog } from "../catalog.ts";
import {
  SafeFetchError,
  createSafeFetcher,
  validatePublicHttpsUrl,
  type SafeFetcher,
} from "./safe-fetch.ts";
import {
  HOSTED_INDEX_LIMITS,
  parseHostedIndex,
  type HostedIndex,
  type HostedIndexEntry,
} from "./schema.ts";

/**
 * Discovery client. Network access happens only inside `refresh`, which a user action calls;
 * `readCache` never touches the network. The request is a bare GET of the index URL: no body,
 * query, cookies, credentials, profile names, workspace paths or installed-package lists.
 */
export const DEFAULT_HOSTED_INDEX_URL =
  "https://git.jarodschupp.com/Synthryn/sypi-plugin-index/raw/branch/main/index.json";
const CACHE_FILE = "plugin-index.json";

export interface HostedIndexConfiguration {
  readonly url: string;
  /** Operator opt-in for self-hosted forges on private addresses. */
  readonly allowPrivateAddresses: boolean;
}

/** `SYPI_PLUGIN_INDEX_URL` overrides the default; private addresses need an explicit second opt-in. */
export function resolveHostedIndexConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): HostedIndexConfiguration {
  const url = env["SYPI_PLUGIN_INDEX_URL"] ?? DEFAULT_HOSTED_INDEX_URL;
  validatePublicHttpsUrl(url);
  return { url, allowPrivateAddresses: env["SYPI_PLUGIN_INDEX_ALLOW_PRIVATE"] === "1" };
}

export interface HostedIndexView {
  readonly index: HostedIndex;
  readonly fetchedAt: string;
  /** Entries whose immutable pin changed upstream since the cached copy; never listed. */
  readonly hidden: readonly string[];
}
export type HostedIndexRefresh =
  | ({ readonly status: "fresh" } & HostedIndexView)
  | ({ readonly status: "cached"; readonly reason: string } & HostedIndexView)
  | { readonly status: "unavailable"; readonly reason: string };

interface CacheDocument {
  readonly fetchedAt: string;
  readonly etag?: string;
  readonly index: HostedIndex;
}

export interface HostedIndexClient {
  readCache(): Promise<HostedIndexView | undefined>;
  refresh(signal?: AbortSignal): Promise<HostedIndexRefresh>;
}

function identityKey(entry: HostedIndexEntry): string {
  return JSON.stringify([entry.origin, entry.id, entry.version]);
}

async function readCacheDocument(directory: string): Promise<CacheDocument | undefined> {
  try {
    const bytes = await readFile(join(directory, CACHE_FILE));
    if (bytes.byteLength > HOSTED_INDEX_LIMITS.documentBytes + 4096) return undefined;
    const value = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    if (typeof value["fetchedAt"] !== "string") return undefined;
    return {
      fetchedAt: value["fetchedAt"],
      ...(typeof value["etag"] === "string" ? { etag: value["etag"] } : {}),
      index: parseHostedIndex(value["index"]),
    };
  } catch {
    // A missing, truncated or tampered cache is simply an empty cache.
    return undefined;
  }
}

async function writeCacheDocument(directory: string, document: CacheDocument): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${CACHE_FILE}.${randomBytes(6).toString("hex")}`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(document)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, join(directory, CACHE_FILE));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Pins listed in `previous` are immutable: a different digest for the same version is hidden. */
function withoutChangedPins(
  next: HostedIndex,
  previous: HostedIndex | undefined,
): { index: HostedIndex; hidden: string[] } {
  if (!previous) return { index: next, hidden: [] };
  const prior = new Map(previous.packages.map((entry) => [identityKey(entry), entry]));
  const hidden: string[] = [];
  const packages = next.packages.filter((entry) => {
    const before = prior.get(identityKey(entry));
    if (
      before &&
      (before.manifestSha256 !== entry.manifestSha256 ||
        before.artifactSha256 !== entry.artifactSha256)
    ) {
      hidden.push(`${entry.origin}#${entry.id}@${entry.version}`);
      return false;
    }
    return true;
  });
  return { index: { ...next, packages }, hidden };
}

export function createHostedIndexClient(options: {
  readonly url: string;
  readonly cacheDirectory: string;
  readonly fetcher: SafeFetcher;
  readonly now?: () => Date;
}): HostedIndexClient {
  validatePublicHttpsUrl(options.url);
  const now = options.now ?? (() => new Date());
  return {
    async readCache() {
      const cached = await readCacheDocument(options.cacheDirectory);
      return cached && { index: cached.index, fetchedAt: cached.fetchedAt, hidden: [] };
    },
    async refresh(signal) {
      const cached = await readCacheDocument(options.cacheDirectory);
      const fallback = (reason: string): HostedIndexRefresh =>
        cached
          ? {
              status: "cached",
              reason,
              index: cached.index,
              fetchedAt: cached.fetchedAt,
              hidden: [],
            }
          : { status: "unavailable", reason };
      let response;
      try {
        response = await options.fetcher.fetchBytes(options.url, {
          maxBytes: HOSTED_INDEX_LIMITS.documentBytes,
          redirects: "same-origin",
          ...(cached?.etag !== undefined ? { ifNoneMatch: cached.etag } : {}),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        return fallback(error instanceof SafeFetchError ? error.reason : "network-error");
      }
      const fetchedAt = now().toISOString();
      if (response.status === 304 && cached) {
        await writeCacheDocument(options.cacheDirectory, { ...cached, fetchedAt });
        return { status: "fresh", index: cached.index, fetchedAt, hidden: [] };
      }
      let index: HostedIndex;
      try {
        index = parseHostedIndex(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.bytes)),
        );
      } catch {
        return fallback("index-invalid");
      }
      if (cached) {
        // A lower revision is a rollback; the same revision must be byte-identical metadata.
        if (index.revision < cached.index.revision) return fallback("index-rollback");
        if (
          index.revision === cached.index.revision &&
          JSON.stringify(index.packages) !== JSON.stringify(cached.index.packages)
        )
          return fallback("index-revision-conflict");
      }
      const checked = withoutChangedPins(index, cached?.index);
      const etag = response.headers["etag"];
      await writeCacheDocument(options.cacheDirectory, {
        fetchedAt,
        ...(etag !== undefined && etag.length <= 256 ? { etag } : {}),
        // Keep the original pins for hidden entries so later refreshes still detect the change.
        index: cached && checked.hidden.length > 0 ? mergeKeepingPins(index, cached.index) : index,
      });
      return { status: "fresh", index: checked.index, fetchedAt, hidden: checked.hidden };
    },
  };
}

function mergeKeepingPins(next: HostedIndex, previous: HostedIndex): HostedIndex {
  const prior = new Map(previous.packages.map((entry) => [identityKey(entry), entry]));
  return {
    ...next,
    packages: next.packages.map((entry) => prior.get(identityKey(entry)) ?? entry),
  };
}

export type ListedPackage = CatalogEntry | HostedIndexEntry;

export function isHostedEntry(entry: ListedPackage): entry is HostedIndexEntry {
  return "artifactUrl" in entry;
}

/** Bundled entries win; hosted entries can never shadow or upgrade a bundled identity. */
export function listPackages(
  bundled: PackageCatalog,
  hosted: HostedIndex | undefined,
): readonly ListedPackage[] {
  const taken = new Set(bundled.packages.map((entry) => JSON.stringify([entry.origin, entry.id])));
  return [
    ...bundled.packages,
    ...(hosted?.packages ?? []).filter(
      (entry) => !taken.has(JSON.stringify([entry.origin, entry.id])),
    ),
  ];
}

/** Production wiring; an invalid operator override disables hosted discovery instead of failing startup. */
export function createDefaultHostedIndexClient(
  stateDirectory: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): HostedIndexClient | undefined {
  try {
    const configuration = resolveHostedIndexConfiguration(env);
    return createHostedIndexClient({
      url: configuration.url,
      cacheDirectory: join(stateDirectory, "plugin-index"),
      fetcher: createSafeFetcher({ allowPrivateAddresses: configuration.allowPrivateAddresses }),
    });
  } catch {
    return undefined;
  }
}
