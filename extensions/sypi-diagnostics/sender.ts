/**
 * sypi-diagnostics/sender — the one place a report can leave the machine.
 *
 * The order of the checks is the design: consent, then a configured endpoint,
 * then something worth sending, then size, then the breaker, then the budget.
 * The request is built last, so every refusal happens before a body exists.
 */
import type { Consent, Ingest } from "./config.ts";
import { readDiagnosticsState, updateDiagnosticsState } from "./config.ts";
import {
  afterFailure,
  afterSuccess,
  budgetOf,
  consume,
  inCooloff,
  MAX_PAYLOAD_BYTES,
  withBudget,
} from "./limiter.ts";
import { isEmptyPayload, type DiagnosticsPayload } from "./payload.ts";

const SEND_TIMEOUT_MS = 5_000;

export interface SendRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type Fetcher = (request: SendRequest) => Promise<{ ok: boolean; status: number }>;

/**
 * Why a report did or did not leave. Every value but `sent` means nothing was
 * transmitted and nothing was kept for a later attempt.
 */
export type SendOutcome =
  | "no-endpoint"
  | "no-consent"
  | "empty"
  | "too-large"
  | "cooloff"
  | "rate-limited"
  | "failed"
  | "sent";

export interface SendOptions {
  readonly consent: Consent | undefined;
  readonly ingest: Ingest | undefined;
  readonly now: number;
  readonly fetcher: Fetcher;
}

/** Adapter over the platform's `fetch`, isolated so tests never reach one. */
export function platformFetcher(): Fetcher {
  return async (request: SendRequest): Promise<{ ok: boolean; status: number }> => {
    const response = await fetch(request.url, {
      method: "POST",
      headers: { ...request.headers },
      body: request.body,
      // An ingest host may not hand the payload on to somewhere else.
      redirect: "error",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return { ok: response.ok, status: response.status };
  };
}

function headersFor(ingest: Ingest): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (ingest.key !== "") headers["authorization"] = `Bearer ${ingest.key}`;
  return headers;
}

/**
 * Send one report, or explain why it was dropped. Never throws and never
 * queues: a refusal at any step ends the attempt for good.
 */
export async function sendReport(
  payload: DiagnosticsPayload,
  options: SendOptions,
): Promise<SendOutcome> {
  if (options.consent !== "granted") return "no-consent";
  const ingest = options.ingest;
  if (ingest === undefined) return "no-endpoint";
  if (isEmptyPayload(payload)) return "empty";

  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body, "utf8") > MAX_PAYLOAD_BYTES) return "too-large";

  const now = options.now;
  if (inCooloff(budgetOf(readDiagnosticsState(), now), now)) return "cooloff";

  let allowed = false;
  updateDiagnosticsState((current) => {
    const taken = consume(budgetOf(current, now), now);
    allowed = taken.allowed;
    return withBudget(current, taken.next);
  });
  if (!allowed) return "rate-limited";

  let ok = false;
  try {
    ok = (await options.fetcher({ url: ingest.url, headers: headersFor(ingest), body })).ok;
  } catch {
    ok = false; // network, timeout, refused redirect — all the same answer
  }

  updateDiagnosticsState((current) => {
    const budget = budgetOf(current, now);
    return withBudget(current, ok ? afterSuccess(budget) : afterFailure(budget, now));
  });
  return ok ? "sent" : "failed";
}
