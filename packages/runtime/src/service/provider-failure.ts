import { Redactor } from "../redaction/redactor.ts";

const LIMIT = 200;
const redactor = new Redactor();

/** Credentials of the runtime's own accounts are removed first, then the known token shapes. */
function clean(text: string, secrets: readonly string[]): string {
  const known = secrets.reduce(
    (shown, secret) => (secret ? shown.replaceAll(secret, "[redacted]") : shown),
    text,
  );
  return redactor
    .text("transcript", known)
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
): Promise<string> {
  let detail = "";
  try {
    detail = said(JSON.parse(await reply.clone().text()));
  } catch {
    // A body that is not JSON (or not readable) leaves just the status.
  }
  return clean(`HTTP ${reply.status} ${detail}`, secrets);
}

/** A request that never got an answer: the error's name, code and message, redacted. */
export function describeTransportFailure(error: unknown, secrets: readonly string[]): string {
  if (!(error instanceof Error)) return "request failed";
  const code = "code" in error ? word(error.code) : "";
  return clean(`${error.name} ${code} ${error.message}`, secrets);
}
