/**
 * Terminal-safe hyperlink policy shared by frame producers and hosts.
 * CellFrame keeps link metadata terminal-neutral, but hosts must apply this
 * policy before turning it into OSC 8 bytes.
 */

const URI_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
const SAFE_URI_SCHEMES: ReadonlySet<string> = new Set<string>(["http", "https", "mailto"]);
const TEXT_ENCODER = new TextEncoder();

/** CellLink URIs use the same bounded length as the CellFrame contract. */
export const MAX_HYPERLINK_URI_LENGTH = 16_384;
/** A frame's link table has a bounded UTF-8 metadata footprint. */
export const MAX_HYPERLINK_METADATA_BYTES = 1_048_576;
/** Keep host-side link indexes bounded even when a contract omits item limits. */
export const MAX_HYPERLINK_ENTRIES = 65_536;

export function isHyperlinkMetadataWithinBudget(
  links: readonly Readonly<{ readonly uri: string }>[],
): boolean {
  try {
    if (!isArray(links)) return false;
    const count = links.length;
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_HYPERLINK_ENTRIES) {
      return false;
    }
    let metadataBytes = 0;
    for (let index = 0; index < count; index += 1) {
      const uri = readUri(links[index]);
      if (uri === null || uri.length > MAX_HYPERLINK_URI_LENGTH) return false;
      const byteLength = TEXT_ENCODER.encode(uri).byteLength;
      if (byteLength > MAX_HYPERLINK_METADATA_BYTES - metadataBytes) return false;
      metadataBytes += byteLength;
    }
  } catch {
    return false;
  }
  return true;
}

export type HyperlinkUriRejection =
  | "empty"
  | "too-long"
  | "terminal-control"
  | "unpaired-surrogate"
  | "unsupported-scheme";

export type HyperlinkUriSafety =
  | Readonly<{ readonly ok: true }>
  | Readonly<{ readonly ok: false; readonly reason: HyperlinkUriRejection }>;

/**
 * Classifies a URI for terminal hyperlink emission without resolving or
 * fetching it. Only conservative web and email schemes are linkable.
 */
export function classifyHyperlinkUri(uri: string): HyperlinkUriSafety {
  if (typeof uri !== "string") {
    return Object.freeze({ ok: false, reason: "unsupported-scheme" });
  }
  if (uri.length === 0) return Object.freeze({ ok: false, reason: "empty" });
  if (uri.length > MAX_HYPERLINK_URI_LENGTH) {
    return Object.freeze({ ok: false, reason: "too-long" });
  }
  if (hasUnpairedSurrogate(uri)) {
    return Object.freeze({ ok: false, reason: "unpaired-surrogate" });
  }
  if (hasTerminalControl(uri)) {
    return Object.freeze({ ok: false, reason: "terminal-control" });
  }
  const scheme = URI_SCHEME_PATTERN.exec(uri)?.[1];
  if (scheme === undefined || !SAFE_URI_SCHEMES.has(scheme.toLowerCase())) {
    return Object.freeze({ ok: false, reason: "unsupported-scheme" });
  }
  if (!hasSafeUriShape(uri, scheme.toLowerCase())) {
    return Object.freeze({ ok: false, reason: "unsupported-scheme" });
  }
  return Object.freeze({ ok: true });
}

/** Returns whether a CellLink URI may be emitted as an OSC 8 hyperlink. */
export function isSafeHyperlinkUri(uri: string): boolean {
  return classifyHyperlinkUri(uri).ok;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0x200e ||
      code === 0x200f
    ) {
      return true;
    }
  }
  return false;
}

function hasSafeUriShape(uri: string, scheme: string): boolean {
  if (/\s/u.test(uri)) return false;
  const payload = uri.slice(scheme.length + 1);
  if (scheme === "http" || scheme === "https") {
    if (!payload.startsWith("//")) return false;
    const authority = payload.slice(2).split(/[/?#]/u, 1)[0] ?? "";
    return authority.length > 0 && !authority.includes("@");
  }
  return payload.length > 0 && !payload.startsWith("//");
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function readUri(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const uri = value.uri;
  return typeof uri === "string" ? uri : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
