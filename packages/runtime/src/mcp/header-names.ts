/** RFC 9110 header field-name token. */
const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/u;
/** Names the transports own; a configured header can never replace them. */
const TRANSPORT_OWNED =
  /^(?:accept|content-.*|host|connection|cookie|proxy-.*|sec-.*|mcp-.*|transfer-encoding|user-agent)$/iu;

export function isMcpHeaderToken(name: string): boolean {
  return HEADER_TOKEN.test(name) && !TRANSPORT_OWNED.test(name);
}

/** A user-configured header: a valid token the transports and the bearer token do not own. */
export function isCustomMcpHeaderName(name: string): boolean {
  return isMcpHeaderToken(name) && name.toLowerCase() !== "authorization";
}
