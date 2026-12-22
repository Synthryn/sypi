import { parseCatalogEntry, type CatalogEntry } from "../catalog.ts";
import { validatePublicHttpsUrl } from "./safe-fetch.ts";

// The hosted index is unsigned: a listing is no endorsement, and ownership evidence only says the
// declared origin served the metadata.
interface HostedIndexEvidence {
  readonly kind: "origin-hosted";
  /** Final manifest URL after bounded same-origin redirects; always under the claimed origin. */
  readonly manifestFinalUrl: string;
  /** Host that finally served the artifact bytes the crawler hashed (may be a CDN). */
  readonly artifactFinalHost: string;
}
export interface HostedIndexEntry extends CatalogEntry {
  readonly provenance: "community";
  /** Publisher-declared immutable release tag. */
  readonly tag: string;
  readonly manifestUrl: string;
  readonly artifactUrl: string;
  readonly evidence: HostedIndexEvidence;
}
export interface HostedIndex {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly generatedAt: string;
  readonly packages: readonly HostedIndexEntry[];
}

const HOSTED_INDEX_LIMITS = Object.freeze({
  documentBytes: 2 * 1024 * 1024,
  packages: 512,
  descriptionLength: 512,
});

const BLOCKED_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2069],
  [0xfeff, 0xfeff],
];
/** Remove terminal/bidi/zero-width controls so publisher text cannot spoof or drive the TUI. */
export function sanitizeDescription(value: string): string {
  const visible = Array.from(value.normalize("NFKC"), (character) => {
    const code = character.codePointAt(0) ?? 0;
    return BLOCKED_RANGES.some(([low, high]) => code >= low && code <= high) ? " " : character;
  }).join("");
  return visible.replace(/\s+/gu, " ").trim().slice(0, HOSTED_INDEX_LIMITS.descriptionLength);
}

/** Canonical publisher origin: `https://host/segment[/…]`, no query, fragment or trailing slash. */
export function canonicalOrigin(value: string): string {
  const url = validatePublicHttpsUrl(value);
  if (url.search || url.pathname === "/" || url.pathname.includes("//") || url.href !== value)
    throw new Error("Invalid publisher origin");
  if (url.pathname.endsWith("/")) throw new Error("Invalid publisher origin");
  return value;
}

/** True when `candidate` is served by `origin`'s own host under its path prefix. */
export function urlUnderOrigin(candidate: string, origin: string): boolean {
  let url: URL;
  try {
    url = validatePublicHttpsUrl(candidate);
  } catch {
    return false;
  }
  const base = new URL(origin);
  if (url.host !== base.host) return false;
  // Decoded dot-segments are already normalised by URL; the trailing slash prevents
  // `/owner/repo` matching `/owner/repo-evil`.
  return url.pathname === base.pathname || url.pathname.startsWith(`${base.pathname}/`);
}

const TAG = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

function text(value: unknown): value is string {
  return typeof value === "string";
}

function parseHostedIndexEntry(value: unknown): HostedIndexEntry {
  const base = parseCatalogEntry(value);
  const entry = value as Record<string, unknown>;
  if (base.provenance !== "community") throw new Error("Hosted index cannot grant official status");
  const origin = canonicalOrigin(base.origin);
  const tag = entry["tag"];
  const manifestUrl = entry["manifestUrl"];
  const artifactUrl = entry["artifactUrl"];
  const evidence = entry["evidence"] as Record<string, unknown> | null;
  if (
    !text(tag) ||
    !TAG.test(tag) ||
    !text(manifestUrl) ||
    !text(artifactUrl) ||
    base.source !== manifestUrl ||
    !urlUnderOrigin(manifestUrl, origin) ||
    !urlUnderOrigin(artifactUrl, origin) ||
    !evidence ||
    typeof evidence !== "object" ||
    evidence["kind"] !== "origin-hosted" ||
    !text(evidence["manifestFinalUrl"]) ||
    !urlUnderOrigin(evidence["manifestFinalUrl"], origin) ||
    !text(evidence["artifactFinalHost"]) ||
    !/^[a-z0-9.-]{3,253}$/u.test(evidence["artifactFinalHost"])
  )
    throw new Error("Invalid hosted package");
  const description = sanitizeDescription(base.description);
  if (!description) throw new Error("Invalid hosted package");
  return {
    id: base.id,
    origin,
    version: base.version,
    provenance: "community",
    description,
    source: base.source,
    manifestSha256: base.manifestSha256,
    artifactSha256: base.artifactSha256,
    tag,
    manifestUrl,
    artifactUrl,
    evidence: {
      kind: "origin-hosted",
      manifestFinalUrl: evidence["manifestFinalUrl"],
      artifactFinalHost: evidence["artifactFinalHost"],
    },
  };
}

/** Parses untrusted bytes; the result holds only known, sanitized fields. */
export function parseHostedIndex(value: unknown): HostedIndex {
  const document = value as Record<string, unknown> | null;
  if (
    !document ||
    typeof document !== "object" ||
    document["schemaVersion"] !== 1 ||
    typeof document["revision"] !== "number" ||
    !Number.isSafeInteger(document["revision"]) ||
    document["revision"] < 1 ||
    !text(document["generatedAt"]) ||
    !ISO.test(document["generatedAt"]) ||
    !Array.isArray(document["packages"]) ||
    document["packages"].length > HOSTED_INDEX_LIMITS.packages
  )
    throw new Error("Invalid hosted index");
  const identities = new Set<string>();
  const packages = document["packages"].map((item: unknown) => {
    const entry = parseHostedIndexEntry(item);
    const identity = JSON.stringify([entry.origin, entry.id, entry.version]);
    if (identities.has(identity)) throw new Error("Duplicate hosted package");
    identities.add(identity);
    return entry;
  });
  return {
    schemaVersion: 1,
    revision: document["revision"],
    generatedAt: document["generatedAt"],
    packages,
  };
}
