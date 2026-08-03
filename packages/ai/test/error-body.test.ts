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

    expect(formatted).toBe("OpenAI API error: provider.response_failed (503)");
    expect(formatted).not.toContain("secret");
  });
});
