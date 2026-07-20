/**
 * jardopi-osc/linkify — wrap `file:line` citations in OSC 8 hyperlinks.
 *
 * A pure, deterministic transform (no I/O, no clock): scan text for `path:line`
 * references that carry a recognizable source/doc extension and rewrite each as
 * a clickable link to a `file://` URI, leaving the visible text (still
 * `path:line`) untouched. The matcher is deliberately narrow — the same
 * lookbehind + extension allowlist jardopi-verify uses — so URLs
 * (`site.com:8080`), clock times (`9:45`) and versions (`1.2:3`) never match.
 *
 * Only paths that resolve INSIDE the project are linked; an out-of-project or
 * escaping path is left as plain text (we only vouch for files under the working
 * tree). If the text already carries an ESC byte — pre-existing ANSI or another
 * extension's escapes — the whole transform is skipped, so nothing is mangled.
 */
import { isAbsolute, resolve, sep } from "node:path";
import { hyperlink } from "./osc.ts";

/** ESC (0x1b) — presence means the text already holds escapes; leave it alone. */
const ESC = String.fromCharCode(0x1b);

/**
 * Match a `path:line` (optionally `:col`) where the path ends in a known
 * source/doc extension. The leading negative lookbehind rejects a start mid
 * path/URL/email so `https://host/a.js:10` never matches; the extension
 * allowlist rejects domains, times and versions. Mirrors jardopi-verify's
 * CITATION_RE (L1 forbids importing it from a sibling extension).
 */
const CITATION_RE =
  /(?<![\w./:@-])((?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|mdx?|py|go|rs|java|rb|c|h|cc|cpp|hpp|cs|txt|toml|ya?ml|sh|bash|css|scss|less|html?|sql)):(\d{1,6})(?::\d{1,6})?/gi;

/** Above this size, skip linkification entirely — a huge dump is not worth the scan. */
const MAX_TEXT_BYTES = 262_144;

/**
 * Resolve `path` to an absolute path INSIDE `cwd`, or `undefined` when it points
 * outside the project (absolute elsewhere, or escaping via `..`). Only files
 * under the working tree get linked.
 */
function resolveInProject(path: string, cwd: string): string | undefined {
  const root = resolve(cwd);
  const abs = isAbsolute(path) ? resolve(path) : resolve(root, path);
  if (abs !== root && !abs.startsWith(root + sep)) return undefined;
  return abs;
}

/**
 * Rewrite every in-project `path:line` in `text` as an OSC 8 hyperlink to its
 * `file://` URI. Returns the text unchanged when there is nothing to link, the
 * text is oversized, or it already contains escapes.
 */
export function linkifyCitations(text: string, cwd: string): string {
  if (text.length > MAX_TEXT_BYTES) return text;
  if (text.includes(ESC)) return text;
  return text.replace(CITATION_RE, (match, path: string) => {
    const abs = resolveInProject(path, cwd);
    if (abs === undefined) return match;
    const uri = encodeURI(`file://${abs}`);
    return hyperlink(uri, match);
  });
}
