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
  return [label, note].filter(Boolean).join(": ");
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

/** The provider's own words for a model it would not serve (HTTP 404), from a `describeRejection` detail. */
export function unservedModel(detail: string | undefined): string | undefined {
  const message = /^HTTP 404 (.+)$/u.exec(detail ?? "")?.[1];
  return message === undefined ? undefined : `${message} (HTTP 404)`;
}

/** A request that never got an answer: the error's name, code and message, redacted. */
export function describeTransportFailure(
  error: unknown,
  secrets: readonly string[],
  redact: Redact,
): string {
  if (!(error instanceof Error)) return "request failed";
  const code = "code" in error ? word(error.code) : "";
  return clean(`${error.name} ${code} ${error.message}`, secrets, redact);
}
