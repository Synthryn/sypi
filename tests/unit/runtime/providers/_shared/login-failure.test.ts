import { describe, expect, it } from "vitest";
import {
  exchangeFailure,
  HttpStatusError,
  LoginFailure,
  statusClass,
} from "../../../../../packages/runtime/src/providers/_shared/login-failure.ts";

describe("exchangeFailure", () => {
  it.each([
    [401, "401 unauthorized"],
    [403, "403 forbidden"],
    [404, "404 not found"],
    [429, "429 rate limited"],
    [503, "503 server error"],
    [400, "400 rejected"],
  ])("classifies HTTP %i", (status, label) => {
    expect(statusClass(status)).toBe(label);
    const failure = exchangeFailure(new HttpStatusError(status));
    expect(failure).toBeInstanceOf(LoginFailure);
    expect(failure.message).toBe(`Provider token exchange failed (HTTP ${label}); login again`);
  });

  it("names a network failure and withholds anything else", () => {
    expect(exchangeFailure(new TypeError("fetch failed secret-token")).message).toBe(
      "Provider token exchange failed (network error); login again",
    );
    expect(exchangeFailure(new Error("secret-token")).message).not.toContain("secret-token");
  });
});
