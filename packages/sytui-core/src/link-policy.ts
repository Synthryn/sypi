/**
 * Terminal-safe hyperlink policy shared by frame admission and hosts.
 * Hosts repeat this check for untrusted CellFrame values before turning them
 * into OSC 8 bytes.
 */

const URI_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
const SAFE_URI_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto"]);

/** CellLink URIs use the same bounded length as the CellFrame contract. */
export const MAX_HYPERLINK_URI_LENGTH = 16_384;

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
 * fetching it. The admitted schemes are exactly `http:`, `https:`, and
 * `mailto:`; local paths and executable/custom schemes stay inert.
 */
export function classifyHyperlinkUri(uri: string): HyperlinkUriSafety {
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
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
