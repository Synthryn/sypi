import { describe, expect, it, vi } from "vitest";
import {
  createExtensionOAuthHost,
  type ExtensionOAuthHostIO,
} from "../src/core/extension-oauth-host.ts";

const credentials: NonNullable<ExtensionOAuthHostIO["credentials"]> = {
  get: async () => undefined,
  set: async () => {},
  delete: async () => false,
};

describe("extension OAuth host", () => {
  it("owns device authorization polling", async () => {
    const requests: Array<{ readonly url: string; readonly init?: RequestInit }> = [];
    const responses = [
      {
        status: 200,
        body: {
          device_code: "device-secret",
          user_code: "ABCD-1234",
          verification_uri: "https://auth.example/activate",
          interval: 1,
          expires_in: 60,
        },
      },
      { status: 400, body: { error: "authorization_pending" } },
      {
        status: 200,
        body: { access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 120 },
      },
    ];
    const fetchImpl: typeof fetch = async (input, init) => {
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      requests.push({ url: String(input), ...(init === undefined ? {} : { init }) });
      const response = responses.shift();
      if (response === undefined) throw new Error("scripted OAuth response exhausted");
      return new Response(JSON.stringify(response.body), { status: response.status });
    };
    const delays: number[] = [];
    const codes: string[] = [];
    const host = createExtensionOAuthHost({
      credentials,
      fetch: fetchImpl,
      now: () => 1_000,
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
      },
    });

    const tokens = await host.authorizeDevice({
      deviceAuthUrl: "https://auth.example/device",
      tokenUrl: "https://auth.example/token",
      clientId: "public-client",
      scopes: ["read", "offline"],
      headers: { "X-Client": "first-party" },
      onDeviceCode: (info) => codes.push(info.userCode),
    });

    expect(tokens).toEqual({
      access: "access-secret",
      refresh: "refresh-secret",
      expires: 121_000,
    });
    expect(codes).toEqual(["ABCD-1234"]);
    expect(delays).toEqual([1_000, 1_000]);
    expect(requests.map((request) => request.url)).toEqual([
      "https://auth.example/device",
      "https://auth.example/token",
      "https://auth.example/token",
    ]);
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    expect(new URLSearchParams(String(requests[0]?.init?.body)).get("scope")).toBe("read offline");
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    expect(new URLSearchParams(String(requests[1]?.init?.body)).get("device_code")).toBe(
      "device-secret",
    );
    expect(requests[0]?.init?.headers).toMatchObject({ "X-Client": "first-party" });
  });

  it("owns PKCE authorization and returns only projected token material", async () => {
    const requests: Array<{ readonly url: string; readonly init?: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      requests.push({ url: String(input), ...(init === undefined ? {} : { init }) });
      return new Response(
        JSON.stringify({
          access_token: "access-secret",
          refresh_token: "refresh-secret",
          expires_in: 60,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const authorizeUrls: string[] = [];
    const host = createExtensionOAuthHost({
      credentials,
      fetch: fetchImpl,
      now: () => 1_000,
      random: (size) => Buffer.alloc(size, size),
      waitForCallback: async (_redirectUri, expectedState) => ({
        code: "one-time-code",
        state: expectedState,
      }),
    });

    const tokens = await host.authorizeCode({
      authUrl: "https://auth.example/authorize",
      tokenUrl: "https://auth.example/token",
      clientId: "public-client",
      redirectUri: "http://127.0.0.1:8976/callback",
      scopes: ["read", "offline"],
      authParams: { resource: "https://api.example", prompt: "consent" },
      tokenParams: { resource: "https://api.example" },
      tokenHeaders: { "X-Client": "sypi-test" },
      onAuthUrl: (url) => authorizeUrls.push(url),
    });

    expect(tokens).toEqual({ access: "access-secret", refresh: "refresh-secret", expires: 61_000 });
    const authorize = new URL(authorizeUrls[0] ?? "");
    expect(authorize.searchParams.get("client_id")).toBe("public-client");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("scope")).toBe("read offline");
    expect(authorize.searchParams.get("resource")).toBe("https://api.example");
    expect(authorize.searchParams.get("prompt")).toBe("consent");
    const exchange = requests[0];
    if (exchange === undefined) throw new Error("token exchange was not sent");
    expect(exchange.url).toBe("https://auth.example/token");
    expect(exchange.init?.headers).toMatchObject({ "X-Client": "sypi-test" });
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    const form = new URLSearchParams(String(exchange.init?.body));
    expect(form.get("code")).toBe("one-time-code");
    expect(form.get("resource")).toBe("https://api.example");
    expect(form.get("code_verifier")).not.toBe("");
  });

  it("retains a rotating refresh credential without exposing the response body", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ access_token: "next-access" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const host = createExtensionOAuthHost({ credentials, fetch: fetchImpl, now: () => 2_000 });
    const tokens = await host.refreshCode({
      tokenUrl: "https://auth.example/token",
      clientId: "public-client",
      refreshToken: "keep-refresh",
      tokenParams: { resource: "https://api.example" },
    });

    expect(tokens).toEqual({ access: "next-access", refresh: "keep-refresh" });
    const init = fetchImpl.mock.calls[0]?.[1];
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("keep-refresh");
  });

  it("rejects non-HTTPS authorization and token endpoints before network access", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const host = createExtensionOAuthHost({ credentials, fetch: fetchImpl });
    await expect(
      host.authorizeCode({
        authUrl: "http://auth.example/authorize",
        tokenUrl: "https://auth.example/token",
        clientId: "public-client",
        redirectUri: "http://127.0.0.1:8976/callback",
        onAuthUrl: () => {},
      }),
    ).rejects.toThrow("authorization endpoint must use https");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("bounds a token transport that ignores abort", async () => {
    vi.useFakeTimers();
    try {
      const host = createExtensionOAuthHost({
        credentials,
        fetch: () => new Promise<Response>(() => undefined),
      });
      const pending = host.refreshCode({
        tokenUrl: "https://auth.example/token",
        clientId: "public-client",
        refreshToken: "refresh-secret",
        timeoutMs: 1_000,
      });
      const refusal = pending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await refusal).toMatchObject({
        message: expect.stringContaining("token request timed out after 1s"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the token body read, not just the headers", async () => {
    vi.useFakeTimers();
    try {
      const host = createExtensionOAuthHost({
        credentials,
        fetch: async () =>
          ({ status: 200, json: () => new Promise<never>(() => undefined) }) as unknown as Response,
      });
      const pending = host.refreshCode({
        tokenUrl: "https://auth.example/token",
        clientId: "public-client",
        refreshToken: "refresh-secret",
        timeoutMs: 1_000,
      });
      const refusal = pending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await refusal).toMatchObject({
        message: expect.stringContaining("token request timed out after 1s"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the device endpoint body read under the same deadline", async () => {
    vi.useFakeTimers();
    try {
      const host = createExtensionOAuthHost({
        credentials,
        fetch: async () =>
          ({ status: 200, json: () => new Promise<never>(() => undefined) }) as unknown as Response,
        sleep: async () => {},
      });
      const pending = host.authorizeDevice({
        deviceAuthUrl: "https://auth.example/device",
        tokenUrl: "https://auth.example/token",
        clientId: "public-client",
        onDeviceCode: () => {},
        timeoutMs: 1_000,
      });
      const refusal = pending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await refusal).toMatchObject({
        message: expect.stringContaining("request timed out after 1s"),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
