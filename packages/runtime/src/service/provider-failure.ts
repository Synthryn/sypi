/** A saved view keeps at most 400 characters of detail; a router's explanation can take most of that. */
const LIMIT = 400;
/** Masks stored secrets and known token shapes: the runtime redactor. */
export type Redact = (text: string) => string;

/** Credentials of the runtime's own accounts are removed first, then the known token shapes. */
function clean(text: string, secrets: readonly string[], redact: Redact): string {
  const known = secrets.reduce(
    (shown, secret) => (secret ? shown.replaceAll(secret, "[redacted]") : shown),
    text,
  );
  return redact(known)
    .replace(/[\p{C}\s]+/gu, " ")
    .trim()
    .slice(0, LIMIT);
}

const word = (value: unknown): string => (typeof value === "string" ? value : "");

function said(body: unknown): string {
  const error = body !== null && typeof body === "object" && "error" in body ? body.error : body;
  if (typeof error === "string") return error;
  if (error === null || typeof error !== "object") return "";
  const label =
    "code" in error ? word(error.code) || ("type" in error ? word(error.type) : "") : "";
  const note = "message" in error ? word(error.message) : "";
  // Not "label: note": a code like `invalid_api_key:` would make the redactor mask the next word.
  return [label, note].filter(Boolean).join(" - ");
}

/** What the provider said about a refused request: its status, error code and message. */
export async function describeRejection(
  reply: Response,
  secrets: readonly string[],
  redact: Redact,
): Promise<string> {
  let detail = "";
  try {
    detail = said(JSON.parse(await reply.clone().text()));
  } catch {
    // A body that is not JSON (or not readable) leaves just the status.
  }
  return clean(`HTTP ${reply.status} ${detail}`, secrets, redact);
}

/**
 * The provider's own words where they say what to change, from a `describeRejection` detail: a
 * model it would not serve (HTTP 404), or a request the account's credit does not cover (HTTP 402).
 */
export function providerExplanation(detail: string | undefined): string | undefined {
  const [, status, message] = /^HTTP (40[24]) (.+)$/u.exec(detail ?? "") ?? [];
  if (message === undefined) return undefined;
  return status === "402"
    ? `${message} (HTTP 402). Add credit or raise the key's credit limit with the provider.`
    : `${message} (HTTP 404)`;
}

/** A request that never got an answer: the error's code and message, redacted. */
export function describeTransportFailure(
  error: unknown,
  secrets: readonly string[],
  redact: Redact,
): string {
  if (!(error instanceof Error)) return "request failed";
  const code = "code" in error ? word(error.code) : "";
  return clean(`${code} ${error.message}`, secrets, redact);
}

/**
 * Why a reply that had already started did not finish: the parser's reason, the provider's words, or
 * a lost connection. Undefined when the turn did not fail that way.
 */
export function describeStreamFailure(
  result: object | undefined,
  secrets: readonly string[],
  redact: Redact,
): { readonly detail: string } | undefined {
  if (result === undefined || !("error" in result)) return undefined;
  const { error } = result;
  if (error === null || typeof error !== "object" || !("kind" in error)) return undefined;
  if (error.kind === "transport") return { detail: "connection lost" };
  if (error.kind === "protocol") {
    const reason = "reason" in error ? word(error.reason) : "";
    return { detail: clean(`protocol error: ${reason}`, secrets, redact) };
  }
  if (error.kind !== "provider") return undefined;
  const code = "code" in error ? word(error.code) : "type" in error ? word(error.type) : "";
  const note = "message" in error ? word(error.message) : "";
  const words = [code, note].filter(Boolean).join(" - ");
  return { detail: clean(`provider error: ${words}`, secrets, redact) };
}
