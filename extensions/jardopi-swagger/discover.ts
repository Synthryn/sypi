/**
 * jardopi-swagger/discover — resolve a base URL to its OpenAPI spec URL.
 *
 * Removes the manual "point me at the spec" step: given a base URL, find the
 * document via RFC 8631 (`service-desc` / `describedby` `Link` headers) and, as
 * a fallback, the common convention paths (`/openapi.json`, `/openapi.yaml`,
 * `/swagger.json`, …). Every candidate is *probed* — fetched and confirmed to
 * parse as an OpenAPI document — before it's accepted, so a stale link header or
 * a 404 landing page never dead-ends discovery. Uses the same injected
 * `SpecFetcher` as `load`, so it inherits the SSRF hardening and stays testable
 * without a socket.
 */
import { normalize } from "@scalar/openapi-parser";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { assertHttp, type FetchedSpec, type SpecFetcher, SwaggerError } from "./net.ts";

/**
 * Origin-relative convention locations, tried in order. Absolute paths resolve
 * against the base's origin (`new URL("/openapi.json", base)`), which is where
 * these documents almost always live.
 */
const CONVENTION_PATHS = [
  "/openapi.json",
  "/openapi.yaml",
  "/swagger.json",
  "/swagger.yaml",
  "/v3/api-docs",
] as const;

/** The RFC 8631 / IANA link relations that point at a machine-readable spec. */
const SPEC_RELS = ["service-desc", "describedby"] as const;

/**
 * A normalized document is an OpenAPI spec iff it carries the version
 * discriminator. Validating the fetched-and-parsed candidate with Typebox keeps
 * us from ever trusting an HTML 404 page or an unrelated JSON body.
 */
const OpenApiDiscriminator = Type.Union([
  Type.Object({ openapi: Type.String() }),
  Type.Object({ swagger: Type.String() }),
]);

/** True if `text` parses (JSON or YAML) to something with an openapi/swagger key. */
function looksLikeOpenApi(text: string): boolean {
  let parsed: unknown;
  try {
    parsed = normalize(text);
  } catch {
    // Unparseable (e.g. an HTML error page) — definitively not a spec.
    return false;
  }
  return Check(OpenApiDiscriminator, parsed);
}

interface ParsedLink {
  uri: string;
  rel: Set<string>;
}

/** Parse an HTTP `Link` header into its `<uri>; rel=…` entries. */
function parseLinks(header: string): ParsedLink[] {
  const links: ParsedLink[] = [];
  // <uri> followed by its `; key=value` params, stopping before the next entry.
  const entryRe = /<([^>]*)>((?:\s*;\s*[^;,<]+)*)/g;
  for (let m = entryRe.exec(header); m !== null; m = entryRe.exec(header)) {
    const uri = m[1] ?? "";
    const params = m[2] ?? "";
    const rel = new Set<string>();
    const relMatch = /;\s*rel\s*=\s*(?:"([^"]*)"|([^";,\s]+))/i.exec(params);
    if (relMatch !== null) {
      const value = relMatch[1] ?? relMatch[2] ?? "";
      for (const token of value.trim().split(/\s+/)) {
        if (token !== "") rel.add(token.toLowerCase());
      }
    }
    if (uri !== "") links.push({ uri, rel });
  }
  return links;
}

/** Absolute spec URLs advertised by a `Link` header, ordered by relation priority. */
function specLinkUrls(header: string, base: string): string[] {
  const links = parseLinks(header);
  const baseHost = new URL(base).host;
  const out: string[] = [];
  for (const wanted of SPEC_RELS) {
    for (const link of links) {
      if (!link.rel.has(wanted)) continue;
      try {
        const resolved = new URL(link.uri, base);
        // Host-pin: a Link header is attacker-controllable if the base is
        // compromised/MITM'd, so a cross-host candidate would be fetched by
        // loadSpec WITH the user's auth — SSRF + credential leak. Only trust
        // same-origin advertised specs; the convention paths are same-origin too.
        if (resolved.host !== baseHost) continue;
        out.push(resolved.href);
      } catch {
        // A malformed advertised URI is simply skipped.
      }
    }
  }
  return out;
}

/**
 * Resolve `base` to the URL of its OpenAPI spec. Throws `SwaggerError` (message
 * user-facing) if the base isn't http(s) or nothing discoverable parses as a spec.
 */
export async function discoverSpecUrl(
  base: string,
  fetcher: SpecFetcher,
  signal: AbortSignal | undefined,
): Promise<string> {
  assertHttp(base); // fail fast on a non-http/invalid base before probing
  const options = signal !== undefined ? { signal } : {};

  // Probe the base once: it carries any RFC 8631 link header, and it might even
  // return the spec directly.
  let baseResp: FetchedSpec | undefined;
  try {
    const result = await fetcher(base, options);
    if (result !== "not-modified") baseResp = result;
  } catch {
    // Base unreachable or non-200 — the convention paths may still resolve.
  }

  const candidates: string[] = [];
  if (baseResp?.linkHeader !== undefined && baseResp.linkHeader !== "") {
    candidates.push(...specLinkUrls(baseResp.linkHeader, base));
  }

  // The base URL itself already being a spec is the most direct answer.
  if (baseResp !== undefined && looksLikeOpenApi(baseResp.text)) return base;

  for (const path of CONVENTION_PATHS) {
    try {
      candidates.push(new URL(path, base).href);
    } catch {
      // Unreachable — CONVENTION_PATHS are valid against any http(s) base.
    }
  }

  const tried: string[] = [];
  for (const candidate of new Set(candidates)) {
    tried.push(candidate);
    try {
      const result = await fetcher(candidate, options);
      if (result !== "not-modified" && looksLikeOpenApi(result.text)) return candidate;
    } catch {
      // 404, wrong host, parse failure — move to the next candidate.
    }
  }

  throw new SwaggerError(
    `could not discover an OpenAPI spec from ${base}. Tried: ${tried.join(", ") || "(none)"}. ` +
      "Pass an explicit spec `url` or `path` instead.",
  );
}
