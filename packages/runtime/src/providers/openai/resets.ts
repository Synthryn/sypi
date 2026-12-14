import { record } from "../_shared/limit-windows.ts";
import {
  type SavedResets,
  type SpendParse,
  spendResult,
  stringOrNull,
} from "../_shared/saved-resets.ts";
import { codexUsageRequest } from "./usage.ts";

const RESETS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";

export function codexResetsRequest(
  accessToken: string,
  chatgptAccountId: string,
): { url: string; headers: Record<string, string> } {
  return { url: RESETS_URL, headers: codexUsageRequest(accessToken, chatgptAccountId).headers };
}

/** `redeemRequestId` is the client's idempotency key for this one spend. */
export function codexSpendRequest(
  accessToken: string,
  chatgptAccountId: string,
  creditId: string,
  redeemRequestId: string,
): { url: string; method: "POST"; headers: Record<string, string>; body: string } {
  return {
    url: `${RESETS_URL}/consume`,
    method: "POST",
    headers: {
      ...codexUsageRequest(accessToken, chatgptAccountId).headers,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      credit_id: creditId,
      redeem_request_id: redeemRequestId,
      account_id: chatgptAccountId,
    }),
  };
}

/** The spendable credits and the provider's own count; undefined when the document has neither. */
export function parseCodexResets(json: unknown): SavedResets | undefined {
  const raw = record(json);
  if (!raw) return undefined;
  const rows = raw["credits"];
  const reported = raw["available_count"];
  if (!Array.isArray(rows) && typeof reported !== "number") return undefined;
  const credits: SavedResets["credits"] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const credit = record(row);
    const id = stringOrNull(credit?.["id"]);
    if (!credit || id === null || (credit["status"] ?? "available") !== "available") continue;
    credits.push({
      id,
      title: stringOrNull(credit["title"]),
      window: stringOrNull(credit["reset_type"]),
      expiresAt: stringOrNull(credit["expires_at"]),
    });
  }
  const available =
    typeof reported === "number" && Number.isFinite(reported)
      ? Math.max(0, Math.trunc(reported))
      : credits.length;
  return { available, credits };
}

/** The spend answer's `code`; a body without one is `http_<status>` on failure and malformed on success. */
export function parseCodexSpend(status: number, json: unknown): SpendParse {
  const code = record(json)?.["code"];
  if (typeof code === "string" && code !== "") return spendResult(code);
  return { failure: status >= 200 && status < 300 ? "malformed_response" : `http_${status}` };
}
