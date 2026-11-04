import { createHash } from "node:crypto";
import { SafeFetchError, type SafeFetcher } from "./safe-fetch.ts";
import {
  canonicalOrigin,
  sanitizeDescription,
  urlUnderOrigin,
  type HostedIndex,
  type HostedIndexEntry,
} from "./schema.ts";

/**
 * Metadata crawler. It reads publisher-declared releases (tag + manifest + artifact reference,
 * directly or through a feed), records what the declared origin served, and stores metadata
 * only. It never executes, unpacks or mirrors artifacts: artifact bytes are streamed through a
 * hash and discarded, only to confirm the declared digest is what the origin serves.
 */
export interface ReleaseDeclaration {
  readonly tag: string;
  readonly manifestUrl: string;
  readonly artifactUrl: string;
  readonly artifactSha256: string;
  readonly description: string;
}
export type IndexSource =
  | ({ readonly kind: "release"; readonly origin: string } & ReleaseDeclaration)
  | { readonly kind: "feed"; readonly origin: string; readonly url: string };
export interface IndexSources {
  readonly schemaVersion: 1;
  readonly sources: readonly IndexSource[];
}

export interface CrawlRejection {
  readonly origin: string;
  readonly subject: string;
  readonly reason: string;
}
export interface CrawlReport {
  readonly accepted: readonly string[];
  readonly rejected: readonly CrawlRejection[];
}
export interface CrawlResult {
  readonly index: HostedIndex;
  readonly report: CrawlReport;
}
export interface CrawlOptions {
  readonly sources: IndexSources;
  readonly fetcher: SafeFetcher;
  /** Previous published index: pins are immutable once listed. */
  readonly previous?: HostedIndex;
  readonly now?: () => Date;
  /** Stream-hash each artifact to confirm the declared digest. Default true. */
  readonly verifyArtifacts?: boolean;
  readonly signal?: AbortSignal;
}

export const CRAWL_LIMITS = Object.freeze({
  sources: 256,
  releasesPerFeed: 64,
  manifestBytes: 256 * 1024,
  feedBytes: 256 * 1024,
  fetches: 4_096,
  /** Equals the installer's archive limit (asserted in metadata.test.ts): larger is never installable. */
  artifactBytes: 32 * 1024 * 1024,
});

const SHA256 = /^sha256:[a-f0-9]{64}$/u;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const ID = /^[a-z0-9][a-z0-9-]{0,127}$/u;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

class Rejection extends Error {}

export function parseIndexSources(value: unknown): IndexSources {
  const document = value as Record<string, unknown> | null;
  if (
    !document ||
    typeof document !== "object" ||
    document["schemaVersion"] !== 1 ||
    !Array.isArray(document["sources"]) ||
    document["sources"].length > CRAWL_LIMITS.sources
  )
    throw new Error("Invalid index sources");
  const sources = document["sources"].map((item: unknown): IndexSource => {
    const source = item as Record<string, unknown> | null;
    if (!source || typeof source !== "object" || typeof source["origin"] !== "string")
      throw new Error("Invalid index source");
    const origin = canonicalOrigin(source["origin"]);
    if (source["kind"] === "feed" && typeof source["url"] === "string")
      return { kind: "feed", origin, url: source["url"] };
    if (source["kind"] === "release") return { kind: "release", origin, ...release(source) };
    throw new Error("Invalid index source");
  });
  return { schemaVersion: 1, sources };
}

function release(value: unknown): ReleaseDeclaration {
  const item = value as Record<string, unknown> | null;
  if (
    !item ||
    typeof item !== "object" ||
    typeof item["tag"] !== "string" ||
    typeof item["manifestUrl"] !== "string" ||
    typeof item["artifactUrl"] !== "string" ||
    typeof item["artifactSha256"] !== "string" ||
    typeof item["description"] !== "string"
  )
    throw new Rejection("release-malformed");
  return {
    tag: item["tag"],
    manifestUrl: item["manifestUrl"],
    artifactUrl: item["artifactUrl"],
    artifactSha256: item["artifactSha256"],
    description: item["description"],
  };
}

function compareEntries(left: HostedIndexEntry, right: HostedIndexEntry): number {
  const a = `${left.origin}\n${left.id}\n${left.version}`;
  const b = `${right.origin}\n${right.id}\n${right.version}`;
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function crawlIndex(options: CrawlOptions): Promise<CrawlResult> {
  const fetcher = options.fetcher;
  const accepted = new Map<string, HostedIndexEntry>();
  const rejected: CrawlRejection[] = [];
  let fetches = 0;
  const budget = () => {
    if (++fetches > CRAWL_LIMITS.fetches) throw new Rejection("fetch-budget");
  };
  const reject = (origin: string, subject: string, error: unknown) =>
    rejected.push({
      origin,
      subject,
      reason:
        error instanceof Rejection
          ? error.message
          : error instanceof SafeFetchError
            ? `fetch-${error.reason}`
            : "unexpected-error",
    });

  async function crawlRelease(origin: string, declaration: ReleaseDeclaration): Promise<void> {
    if (!TAG.test(declaration.tag)) throw new Rejection("tag-invalid");
    if (!SHA256.test(declaration.artifactSha256)) throw new Rejection("artifact-digest-invalid");
    // Ownership evidence: the declared URLs must live under the claimed origin's own path.
    if (!urlUnderOrigin(declaration.manifestUrl, origin))
      throw new Rejection("manifest-outside-origin");
    if (!urlUnderOrigin(declaration.artifactUrl, origin))
      throw new Rejection("artifact-outside-origin");
    budget();
    const manifestResponse = await fetcher.fetchBytes(declaration.manifestUrl, {
      maxBytes: CRAWL_LIMITS.manifestBytes,
      redirects: "same-origin",
      accept: "application/json",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!urlUnderOrigin(manifestResponse.finalUrl, origin))
      throw new Rejection("manifest-redirected-outside-origin");
    const bytes = manifestResponse.bytes;
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) throw new Rejection("manifest-is-archive");
    let manifest: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      manifest = parsed as Record<string, unknown>;
    } catch {
      throw new Rejection("manifest-not-json");
    }
    const identity = manifest["identity"] as Record<string, unknown> | null;
    if (
      manifest["manifestVersion"] !== 1 ||
      !identity ||
      typeof identity !== "object" ||
      typeof identity["origin"] !== "string" ||
      typeof identity["id"] !== "string" ||
      typeof identity["version"] !== "string" ||
      !ID.test(identity["id"]) ||
      !VERSION.test(identity["version"]) ||
      !Array.isArray(manifest["requestedCapabilities"])
    )
      throw new Rejection("manifest-invalid");
    // Owner spoofing: the manifest may only claim the origin that served it.
    if (identity["origin"] !== origin) throw new Rejection("origin-mismatch");
    const description = sanitizeDescription(declaration.description);
    if (!description) throw new Rejection("description-empty");
    const manifestSha256 = `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`;
    let artifactFinalHost = new URL(declaration.artifactUrl).hostname;
    if (options.verifyArtifacts !== false) {
      budget();
      const digest = await fetcher.digest(declaration.artifactUrl, {
        maxBytes: CRAWL_LIMITS.artifactBytes,
        timeoutMs: 120_000,
        redirects: "public",
        accept: "application/gzip, application/octet-stream",
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (digest.sha256 !== declaration.artifactSha256)
        throw new Rejection("artifact-digest-mismatch");
      artifactFinalHost = new URL(digest.finalUrl).hostname;
    }
    const entry: HostedIndexEntry = {
      id: identity["id"],
      origin,
      version: identity["version"],
      provenance: "community",
      description,
      source: declaration.manifestUrl,
      manifestSha256,
      artifactSha256: declaration.artifactSha256,
      tag: declaration.tag,
      manifestUrl: declaration.manifestUrl,
      artifactUrl: declaration.artifactUrl,
      evidence: {
        kind: "origin-hosted",
        manifestFinalUrl: manifestResponse.finalUrl,
        artifactFinalHost,
      },
    };
    const key = JSON.stringify([entry.origin, entry.id, entry.version]);
    const existing = accepted.get(key);
    if (existing) {
      if (
        existing.manifestSha256 !== entry.manifestSha256 ||
        existing.artifactSha256 !== entry.artifactSha256
      )
        throw new Rejection("duplicate-identity-conflict");
      return;
    }
    const prior = options.previous?.packages.find(
      (candidate) =>
        candidate.origin === entry.origin &&
        candidate.id === entry.id &&
        candidate.version === entry.version,
    );
    if (
      prior &&
      (prior.manifestSha256 !== entry.manifestSha256 ||
        prior.artifactSha256 !== entry.artifactSha256)
    ) {
      // A listed version is immutable: a changed upstream digest never replaces the pin.
      accepted.set(key, prior);
      throw new Rejection("pin-changed");
    }
    accepted.set(key, entry);
  }

  for (const source of options.sources.sources) {
    if (options.signal?.aborted) throw new Error("Crawl stopped");
    try {
      if (source.kind === "release") {
        const subject = source.manifestUrl;
        await crawlRelease(source.origin, source).catch((error: unknown) => {
          reject(source.origin, subject, error);
        });
        continue;
      }
      if (!urlUnderOrigin(source.url, source.origin)) throw new Rejection("feed-outside-origin");
      budget();
      const response = await fetcher.fetchBytes(source.url, {
        maxBytes: CRAWL_LIMITS.feedBytes,
        redirects: "same-origin",
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (!urlUnderOrigin(response.finalUrl, source.origin))
        throw new Rejection("feed-redirected-outside-origin");
      let feed: Record<string, unknown>;
      try {
        feed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.bytes));
      } catch {
        throw new Rejection("feed-not-json");
      }
      if (
        !feed ||
        typeof feed !== "object" ||
        feed["schemaVersion"] !== 1 ||
        !Array.isArray(feed["releases"]) ||
        feed["releases"].length > CRAWL_LIMITS.releasesPerFeed
      )
        throw new Rejection("feed-invalid");
      for (const item of feed["releases"]) {
        let declaration: ReleaseDeclaration;
        try {
          declaration = release(item);
        } catch (error) {
          reject(source.origin, source.url, error);
          continue;
        }
        try {
          await crawlRelease(source.origin, declaration);
        } catch (error) {
          reject(source.origin, declaration.manifestUrl, error);
        }
      }
    } catch (error) {
      if (options.signal?.aborted) throw new Error("Crawl stopped", { cause: error });
      reject(source.origin, source.kind === "feed" ? source.url : source.manifestUrl, error);
    }
  }

  const packages = [...accepted.values()].toSorted(compareEntries);
  const previous = options.previous;
  const unchanged =
    previous !== undefined && JSON.stringify(previous.packages) === JSON.stringify(packages);
  const now = (options.now ?? (() => new Date()))()
    .toISOString()
    .replace(/\.\d{3}Z$/u, "Z");
  return {
    index: unchanged
      ? previous
      : {
          schemaVersion: 1,
          revision: (previous?.revision ?? 0) + 1,
          generatedAt: now,
          packages,
        },
    report: {
      accepted: packages.map((entry) => `${entry.origin}#${entry.id}@${entry.version}`),
      rejected,
    },
  };
}
