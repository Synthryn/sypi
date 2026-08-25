import { describe, expect, it } from "vitest";
import { formatProviderError, normalizeProviderError } from "../src/utils/error-body.ts";

describe("provider diagnostic bridge", () => {
  it("retains only a valid HTTP status and a stable local code", () => {
    const diagnostic = normalizeProviderError(
      Object.assign(new Error("token=secret prompt=/private/project"), {
        status: 403,
        body: '{"access_token":"secret"}',
        error: { message: "private prompt" },
      }),
    );

    expect(diagnostic).toEqual({
      status: 403,
      classification: { kind: "auth", retryable: false },
      diagnostic: {
        code: "provider.response_failed",
        message: "provider: response failed",
        status: 403,
      },
    });
    expect(JSON.stringify(diagnostic)).not.toContain("secret");
    expect(JSON.stringify(diagnostic)).not.toContain("private");
  });

  it("uses transport code when no valid response status exists", () => {
    const diagnostic = normalizeProviderError({
      status: 999,
      message: "authorization_code=secret",
    });

    expect(diagnostic).toEqual({
      classification: { kind: "transport", retryable: true },
      diagnostic: {
        code: "provider.transport_failed",
        message: "provider: transport failed",
      },
    });
  });

  it("formats native provider output from stable local fields only", () => {
    const formatted = formatProviderError(
      normalizeProviderError(Object.assign(new Error("refresh_token=secret"), { statusCode: 503 })),
      "OpenAI API error",
    );

    expect(formatted).toBe(
      "OpenAI API error: provider unavailable (503) — retry shortly or choose another available provider",
    );
    expect(formatted).not.toContain("secret");
  });

  it.each([
    [401, "run /login openai or update its API key"],
    [429, "wait for the rate-limit reset or choose another available model"],
    [503, "retry shortly or choose another available provider"],
  ])("adds an actionable hint for HTTP %i without exposing the response", (status, hint) => {
    const formatted = formatProviderError(
      normalizeProviderError({ status, body: "access_token=secret", message: "private response" }),
      undefined,
      "openai",
    );

    const reason =
      status === 401
        ? "authentication failed"
        : status === 429
          ? "rate limit reached"
          : "provider unavailable";
    expect(formatted).toBe(`openai error: ${reason} (${status}) — ${hint}`);
    expect(formatted).not.toContain("secret");
    expect(formatted).not.toContain("private");
  });

  it("adds network guidance while rejecting unsafe provider labels", () => {
    const formatted = formatProviderError(
      normalizeProviderError(new Error("token=secret")),
      undefined,
      "openai\nresponse body: secret",
    );

    expect(formatted).toBe(
      "provider error: network request failed — check the network and proxy settings, then retry or choose another provider",
    );
    expect(formatted).not.toContain("response body");
    expect(formatted).not.toContain("secret");
  });
});
