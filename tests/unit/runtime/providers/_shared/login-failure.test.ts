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
    [400, "400 rejected"],
  ])("classifies HTTP %i", (status, label) => {
    expect(statusClass(status)).toBe(label);
    const failure = exchangeFailure(new HttpStatusError(status));
    expect(failure).toBeInstanceOf(LoginFailure);
    expect(failure.message).toBe(`Provider token exchange failed (HTTP ${label}); login again`);
  });

  it.each([
    ["a lost connection", new TypeError("fetch failed secret-token"), "network error"],
    ["a timeout", new DOMException("secret-token", "TimeoutError"), "network error"],
    ["a server error", new HttpStatusError(503), "HTTP 503 server error"],
  ])("says to try again after %s", (_, error, label) => {
    expect(exchangeFailure(error).message).toBe(
      `Provider token exchange failed (${label}); try again`,
    );
  });

  it("withholds anything else", () => {
    expect(exchangeFailure(new Error("secret-token")).message).not.toContain("secret-token");
  });
});
