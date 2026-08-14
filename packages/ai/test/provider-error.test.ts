import { describe, expect, it } from "vitest";
import { fauxAssistantMessage } from "../src/providers/faux.ts";
import { normalizeProviderError } from "../src/utils/error-body.ts";
import {
  classifyAssistantProviderError,
  classifyProviderError,
  type ProviderErrorKind,
} from "../src/utils/retry.ts";

const EXPECTED_RETRYABILITY = {
  "context-overflow": false,
  payload: false,
  policy: false,
  quota: false,
  auth: false,
  "rate-limit": true,
  "provider-internal": true,
  "invalid-request": false,
  transport: true,
  "incomplete-stream": true,
  unknown: false,
} as const satisfies Record<ProviderErrorKind, boolean>;

describe("provider error classification", () => {
  it.each([
    ["prompt is too long: 200001 tokens > 200000 maximum", "context-overflow"],
    ["request payload too large", "payload"],
    ["request blocked by content policy", "policy"],
    ["insufficient_quota", "quota"],
    ["invalid API key", "auth"],
    ["429 too many requests", "rate-limit"],
    ["503 service unavailable", "provider-internal"],
    ["400 bad request", "invalid-request"],
    ["fetch failed: connection refused", "transport"],
    ["stream ended before a terminal response event", "incomplete-stream"],
    ["unclassified provider failure", "unknown"],
  ] as const)("classifies %s as %s", (errorMessage, kind) => {
    const result = classifyAssistantProviderError(
      fauxAssistantMessage("", { stopReason: "error", errorMessage }),
    );

    expect(result).toEqual({ kind, retryable: EXPECTED_RETRYABILITY[kind] });
  });

  it("does not classify a successful assistant response", () => {
    expect(classifyAssistantProviderError(fauxAssistantMessage("ok"))).toBeUndefined();
  });

  it.each([
    [401, "auth"],
    [408, "transport"],
    [413, "payload"],
    [429, "rate-limit"],
    [503, "provider-internal"],
    [422, "invalid-request"],
    [302, "unknown"],
  ] as const)("classifies HTTP %i as %s", (status, kind) => {
    expect(classifyProviderError({ status })).toEqual({
      kind,
      retryable: EXPECTED_RETRYABILITY[kind],
    });
  });

  it("lets a specific quota class override a generic rate-limit status", () => {
    expect(classifyProviderError({ status: 429, message: "quota exceeded" })).toEqual({
      kind: "quota",
      retryable: false,
    });
  });

  it("adds content-free classifications to normalized SDK errors", () => {
    const result = normalizeProviderError(
      Object.assign(new Error("access_token=secret"), { status: 503 }),
    );

    expect(result.classification).toEqual({ kind: "provider-internal", retryable: true });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});
