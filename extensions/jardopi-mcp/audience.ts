/**
 * jardopi-mcp/audience — RFC 8707 audience binding for MCP bearer tokens.
 *
 * Confused-deputy hardening for a setup that juggles several OAuth'd MCP servers:
 * a bearer minted for server A must never be replayed at server B. RFC 8707
 * (Resource Indicators) binds a token to the specific resource it was issued for;
 * this module enforces that binding at the point of PRESENTATION — the only half
 * of RFC 8707 jardopi-mcp owns.
 *
 * Who owns what: Pi owns the OAuth store
 * (`~/.pi/agent/auth.json`) and the token grant, so jardopi-mcp does NOT mint,
 * re-issue, or re-audience tokens — doing so would also risk L6 (it must present
 * as the provider's own first-party client and never emit "jardopi"). What
 * jardopi-mcp CAN do, purely client-side, is refuse to attach a token to an
 * outbound request whose target resource is not the token's bound audience. That
 * refusal is deterministic, zero-LLM, and adds nothing to the provider-facing
 * identity — it only decides whether an already-granted token is presented here.
 */

/** A bearer token tagged with the resource (audience) it was issued for. */
export interface BoundToken {
  readonly token: string;
  /** The RFC 8707 resource indicator this token is bound to (an absolute URI). */
  readonly audience: string;
}

/**
 * Canonicalize a resource URI for audience comparison (RFC 8707 §2):
 * lowercase scheme/host, drop default port/query/fragment, normalize a
 * trailing slash. An unparseable URI is returned trimmed for string equality.
 */
export function canonicalResource(uri: string): string {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return uri.trim();
  }
  const scheme = url.protocol.toLowerCase(); // includes the trailing ":"
  const host = url.hostname.toLowerCase();
  const port = url.port === "" ? "" : `:${url.port}`; // URL already strips default ports
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
  return `${scheme}//${host}${port}${path}`;
}

/**
 * The `Authorization` value to present for a request targeting
 * `targetResource`, or `undefined` when the audience doesn't match (a
 * confused-deputy attempt) or the binding is absent/empty.
 */
export function bearerForResource(
  bound: BoundToken | undefined,
  targetResource: string,
): string | undefined {
  if (bound === undefined || bound.token === "") return undefined;
  if (canonicalResource(bound.audience) !== canonicalResource(targetResource)) return undefined;
  return `Bearer ${bound.token}`;
}
