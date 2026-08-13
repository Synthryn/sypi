import { afterEach, describe, expect, it, vi } from "vitest";
import { openaiCodexOAuth } from "../src/auth/oauth/openai-codex.ts";

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function getUrl(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (input instanceof Request) return input.url;
  throw new Error(`Unsupported fetch input: ${String(input)}`);
}

function getBodyText(body: RequestInit["body"]): string {
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  throw new Error("Unsupported request body");
}

function createJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${encodedPayload}.signature`;
}

function createAccessToken(accountId: string, expiresAtSeconds?: number): string {
  const payload = {
    ...(expiresAtSeconds === undefined ? {} : { exp: expiresAtSeconds }),
    "https://api.openai.com/auth": {
      chatgpt_account_id: accountId,
    },
  };
  return createJwt(payload);
}

function createIdToken(accountId: string): string {
  return createJwt({
    "https://api.openai.com/auth": {
      chatgpt_account_id: accountId,
    },
  });
}

function deviceAuthPendingResponse(): Response {
  return jsonResponse(
    {
      error: {
        message: "Device authorization is pending. Please try again.",
        type: "invalid_request_error",
        param: null,
        code: "deviceauth_authorization_pending",
      },
    },
    403,
  );
}

function loginOpenAICodexDeviceCodeForTest(options: {
  onDeviceCode(info: {
    userCode: string;
    verificationUri: string;
    intervalSeconds?: number;
    expiresInSeconds?: number;
  }): void;
  signal?: AbortSignal;
}) {
  return openaiCodexOAuth.login({
    signal: options.signal,
    prompt: async (prompt) => {
      if (prompt.type !== "select") throw new Error(`Unexpected prompt: ${prompt.type}`);
      return "device_code";
    },
    notify: (event) => {
      if (event.type === "device_code") {
        const { type: _, ...info } = event;
        options.onDeviceCode(info);
      }
    },
  });
}

describe("OpenAI Codex OAuth", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("logs in with the OpenAI Codex device code flow", async () => {
    vi.useFakeTimers();
    const startTime = new Date("2026-05-20T00:00:00Z");
    vi.setSystemTime(startTime);

    const accessToken = createAccessToken("account-123");
    const deviceInfos: Array<{
      userCode: string;
      verificationUri: string;
      instructions?: string;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }> = [];
    const pollTimes: number[] = [];
    const usercodeInits: RequestInit[] = [];
    const pollInits: RequestInit[] = [];
    const tokenInits: RequestInit[] = [];
    const pollResponses = [
      deviceAuthPendingResponse(),
      jsonResponse({
        authorization_code: "oauth-code",
        code_challenge: "device-code-challenge",
        code_verifier: "device-code-verifier",
      }),
    ];

    const fetchMock = vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>(
      async (input: unknown, init?: RequestInit): Promise<Response> => {
        const url = getUrl(input);

        if (url === "https://auth.openai.com/api/accounts/deviceauth/usercode") {
          usercodeInits.push(init ?? {});
          return jsonResponse({
            device_auth_id: "device-auth-id",
            user_code: "ABCD-1234",
            interval: "5",
          });
        }

        if (url === "https://auth.openai.com/api/accounts/deviceauth/token") {
          pollTimes.push(Date.now());
          pollInits.push(init ?? {});
          const response = pollResponses.shift();
          if (!response) {
            throw new Error("Unexpected extra device auth poll");
          }
          return response;
        }

        if (url === "https://auth.openai.com/oauth/token") {
          tokenInits.push(init ?? {});
          return jsonResponse({
            access_token: accessToken,
            refresh_token: "refresh-token",
            expires_in: 3600,
          });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    );

    vi.stubGlobal("fetch", fetchMock);

    const credentialsPromise = loginOpenAICodexDeviceCodeForTest({
      onDeviceCode: (info) => deviceInfos.push(info),
    });

    for (let i = 0; i < 5 && pollTimes.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(deviceInfos).toEqual([
      {
        userCode: "ABCD-1234",
        verificationUri: "https://auth.openai.com/codex/device",
        intervalSeconds: 5,
        expiresInSeconds: 900,
      },
    ]);
    expect(pollTimes).toEqual([startTime.getTime()]);

    await vi.advanceTimersByTimeAsync(4999);
    expect(pollTimes).toEqual([startTime.getTime()]);

    await vi.advanceTimersByTimeAsync(1);
    await expect(credentialsPromise).resolves.toMatchObject({
      access: accessToken,
      refresh: "refresh-token",
      expires: startTime.getTime() + 5000 + 3600 * 1000,
      accountId: "account-123",
    });
    expect(pollTimes).toEqual([startTime.getTime(), startTime.getTime() + 5000]);

    const usercodeInit = usercodeInits[0];
    expect(usercodeInit?.method).toBe("POST");
    expect(usercodeInit?.headers).toMatchObject({ "Content-Type": "application/json" });
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    expect(JSON.parse(String(usercodeInit?.body))).toEqual({
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
    });

    const pollInit = pollInits[0];
    expect(pollInit?.method).toBe("POST");
    expect(pollInit?.headers).toMatchObject({ "Content-Type": "application/json" });
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    expect(JSON.parse(String(pollInit?.body))).toEqual({
      device_auth_id: "device-auth-id",
      user_code: "ABCD-1234",
    });

    const tokenInit = tokenInits[0];
    expect(tokenInit?.method).toBe("POST");
    expect(tokenInit?.headers).toMatchObject({
      "Content-Type": "application/x-www-form-urlencoded",
    });
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    const params = new URLSearchParams(String(tokenInit?.body));
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
    expect(params.get("code")).toBe("oauth-code");
    expect(params.get("redirect_uri")).toBe("https://auth.openai.com/deviceauth/callback");
    expect(params.get("code_verifier")).toBe("device-code-verifier");
  });

  it("uses the current browser scope contract and accepts a pasted remote callback", async () => {
    const idToken = createIdToken("account-browser");
    let authorizationUrl: URL | undefined;
    let tokenInit: RequestInit | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit): Promise<Response> => {
        expect(getUrl(input)).toBe("https://auth.openai.com/oauth/token");
        tokenInit = init;
        return jsonResponse({
          id_token: idToken,
          access_token: "opaque-access-token",
          refresh_token: "browser-refresh-token",
          expires_in: 3600,
        });
      }),
    );

    await expect(
      openaiCodexOAuth.login({
        prompt: async (prompt) => {
          if (prompt.type === "select") return "browser";
          if (prompt.type === "manual_code") {
            const state = authorizationUrl?.searchParams.get("state");
            if (!state) throw new Error("Authorization URL was not announced before handoff");
            return `http://localhost:1455/auth/callback?code=browser-code&state=${encodeURIComponent(state)}`;
          }
          throw new Error(`Unexpected prompt: ${prompt.type}`);
        },
        notify: (event) => {
          if (event.type === "auth_url") authorizationUrl = new URL(event.url);
        },
      }),
    ).resolves.toMatchObject({
      type: "oauth",
      access: "opaque-access-token",
      refresh: "browser-refresh-token",
      accountId: "account-browser",
    });

    if (!authorizationUrl) throw new Error("OpenAI authorization URL was not announced");
    expect(authorizationUrl.origin).toBe("https://auth.openai.com");
    expect(authorizationUrl.pathname).toBe("/oauth/authorize");
    expect(authorizationUrl.searchParams.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
      "http://localhost:1455/auth/callback",
    );
    expect(authorizationUrl.searchParams.get("scope")).toBe(
      "openid profile email offline_access api.connectors.read api.connectors.invoke",
    );
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizationUrl.searchParams.get("id_token_add_organizations")).toBe("true");
    expect(authorizationUrl.searchParams.get("codex_cli_simplified_flow")).toBe("true");
    expect(authorizationUrl.searchParams.get("originator")).toBe("sypi");

    expect(tokenInit?.method).toBe("POST");
    expect(tokenInit?.headers).toMatchObject({
      "Content-Type": "application/x-www-form-urlencoded",
    });
    const tokenParams = new URLSearchParams(getBodyText(tokenInit?.body));
    expect(tokenParams.get("grant_type")).toBe("authorization_code");
    expect(tokenParams.get("code")).toBe("browser-code");
    expect(tokenParams.get("redirect_uri")).toBe("http://localhost:1455/auth/callback");
    expect(tokenParams.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
    expect(tokenParams.get("code_verifier")).not.toBe("");
  });

  it("surfaces a pasted OpenAI authorization error without exchanging a token", async () => {
    let authorizationUrl: URL | undefined;
    const fetchMock = vi.fn<() => Promise<Response>>(async (): Promise<Response> => {
      throw new Error("Unexpected token exchange");
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openaiCodexOAuth.login({
        prompt: async (prompt) => {
          if (prompt.type === "select") return "browser";
          if (prompt.type === "manual_code") {
            const state = authorizationUrl?.searchParams.get("state");
            if (!state) throw new Error("Authorization URL was not announced before handoff");
            return `http://localhost:1455/auth/callback?error=invalid_scope&state=${encodeURIComponent(state)}`;
          }
          throw new Error(`Unexpected prompt: ${prompt.type}`);
        },
        notify: (event) => {
          if (event.type === "auth_url") authorizationUrl = new URL(event.url);
        },
      }),
    ).rejects.toThrow("OpenAI Codex authorization failed: invalid_scope");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers browser login first and uses the selected OpenAI Codex device code flow", async () => {
    const accessToken = createAccessToken("account-456");
    const selectPrompts: Array<{
      message: string;
      options: readonly { id: string; label: string }[];
    }> = [];
    const deviceInfos: Array<{
      userCode: string;
      verificationUri: string;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>(
        async (input: unknown, init?: RequestInit): Promise<Response> => {
          const url = getUrl(input);
          if (url === "https://auth.openai.com/api/accounts/deviceauth/token") {
            return jsonResponse({
              authorization_code: "oauth-code",
              code_challenge: "device-code-challenge",
              code_verifier: "device-code-verifier",
            });
          }
          if (url === "https://auth.openai.com/oauth/token") {
            return jsonResponse({
              access_token: accessToken,
              refresh_token: "refresh-token",
              expires_in: 3600,
            });
          }
          expect(url).toBe("https://auth.openai.com/api/accounts/deviceauth/usercode");
          // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
          expect(JSON.parse(String(init?.body))).toEqual({
            client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
          });
          return jsonResponse({
            device_auth_id: "device-auth-id",
            usercode: "WXYZ-7890",
            interval: "5",
          });
        },
      ),
    );

    await expect(
      openaiCodexOAuth.login({
        prompt: async (prompt) => {
          if (prompt.type !== "select") throw new Error("Text prompt should not be used");
          selectPrompts.push(prompt);
          return "device_code";
        },
        notify: (event) => {
          if (event.type === "auth_url") throw new Error("Browser login should not start");
          if (event.type === "device_code") {
            const { type: _, ...info } = event;
            deviceInfos.push(info);
          }
        },
      }),
    ).resolves.toMatchObject({
      type: "oauth",
      access: accessToken,
      refresh: "refresh-token",
      accountId: "account-456",
    });

    expect(selectPrompts).toEqual([
      {
        type: "select",
        message: "Select OpenAI Codex login method:",
        options: [
          { id: "browser", label: "Browser login (default)" },
          { id: "device_code", label: "Device code login (headless)" },
        ],
      },
    ]);
    expect(deviceInfos).toEqual([
      {
        userCode: "WXYZ-7890",
        verificationUri: "https://auth.openai.com/codex/device",
        intervalSeconds: 5,
        expiresInSeconds: 900,
      },
    ]);
  });

  it("cancels when OpenAI Codex login method selection is cancelled", async () => {
    await expect(
      openaiCodexOAuth.login({
        prompt: async () => {
          throw new Error("Login cancelled");
        },
        notify: () => {},
      }),
    ).rejects.toThrow("Login cancelled");
  });

  it("cancels the OpenAI Codex device code flow while waiting", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const pollTimes: number[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>(
        async (input: unknown, init?: RequestInit): Promise<Response> => {
          const url = getUrl(input);
          if (url === "https://auth.openai.com/api/accounts/deviceauth/token") {
            pollTimes.push(Date.now());
            return deviceAuthPendingResponse();
          }
          expect(url).toBe("https://auth.openai.com/api/accounts/deviceauth/usercode");
          // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
          expect(JSON.parse(String(init?.body))).toEqual({
            client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
          });
          return jsonResponse({
            device_auth_id: "device-auth-id",
            user_code: "ABCD-1234",
            interval: "5",
          });
        },
      ),
    );

    const credentialsPromise = loginOpenAICodexDeviceCodeForTest({
      onDeviceCode: () => {},
      signal: controller.signal,
    });
    const rejectionPromise = credentialsPromise.then(
      () => new Error("Expected login to fail"),
      (error: unknown) => error,
    );

    for (let i = 0; i < 5 && pollTimes.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(pollTimes).toHaveLength(1);

    controller.abort();
    const rejection = await rejectionPromise;
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe("Login cancelled");
  });

  it("times out the OpenAI Codex device code flow after 15 minutes", async () => {
    vi.useFakeTimers();
    const pollTimes: number[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>(
        async (input: unknown, init?: RequestInit): Promise<Response> => {
          const url = getUrl(input);
          if (url === "https://auth.openai.com/api/accounts/deviceauth/token") {
            pollTimes.push(Date.now());
            return deviceAuthPendingResponse();
          }
          expect(url).toBe("https://auth.openai.com/api/accounts/deviceauth/usercode");
          // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
          expect(JSON.parse(String(init?.body))).toEqual({
            client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
          });
          return jsonResponse({
            device_auth_id: "device-auth-id",
            user_code: "ABCD-1234",
            interval: "60",
          });
        },
      ),
    );

    const credentialsPromise = loginOpenAICodexDeviceCodeForTest({
      onDeviceCode: () => {},
    });
    const rejectionPromise = credentialsPromise.then(
      () => new Error("Expected login to fail"),
      (error: unknown) => error,
    );

    for (let i = 0; i < 5 && pollTimes.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(pollTimes).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    const rejection = await rejectionPromise;
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe("Device flow timed out");
  });

  it("treats OpenAI Codex device auth 403 and 404 responses as pending", async () => {
    vi.useFakeTimers();
    const accessToken = createAccessToken("account-403-404");
    const pollTimes: number[] = [];
    const pollResponses = [
      jsonResponse({ error: "access_denied", error_description: "denied" }, 403),
      new Response("not ready", { status: 404, headers: { "Content-Type": "text/plain" } }),
      jsonResponse({
        authorization_code: "oauth-code",
        code_challenge: "device-code-challenge",
        code_verifier: "device-code-verifier",
      }),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown): Promise<Response> => {
        const url = getUrl(input);
        if (url === "https://auth.openai.com/api/accounts/deviceauth/usercode") {
          return jsonResponse({
            device_auth_id: "device-auth-id",
            user_code: "ABCD-1234",
            interval: "1",
          });
        }
        if (url === "https://auth.openai.com/api/accounts/deviceauth/token") {
          pollTimes.push(Date.now());
          const response = pollResponses.shift();
          if (!response) {
            throw new Error("Unexpected extra device auth poll");
          }
          return response;
        }
        if (url === "https://auth.openai.com/oauth/token") {
          return jsonResponse({
            access_token: accessToken,
            refresh_token: "refresh-token",
            expires_in: 3600,
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }),
    );

    const credentialsPromise = loginOpenAICodexDeviceCodeForTest({
      onDeviceCode: () => {},
    });

    for (let i = 0; i < 5 && pollTimes.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);

    await expect(credentialsPromise).resolves.toMatchObject({
      access: accessToken,
      refresh: "refresh-token",
      accountId: "account-403-404",
    });
    expect(pollTimes).toHaveLength(3);
  });

  it("sanitizes OpenAI Codex device auth poll failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown): Promise<Response> => {
        const url = getUrl(input);
        if (url === "https://auth.openai.com/api/accounts/deviceauth/usercode") {
          return jsonResponse({
            device_auth_id: "device-auth-id",
            user_code: "ABCD-1234",
            interval: "5",
          });
        }
        if (url === "https://auth.openai.com/api/accounts/deviceauth/token") {
          return jsonResponse(
            { error: "server_error", error_description: "credential-sentinel" },
            500,
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }),
    );

    const failure = loginOpenAICodexDeviceCodeForTest({
      onDeviceCode: () => {},
    });
    await expect(failure).rejects.toThrow("OpenAI Codex device auth failed (HTTP 500)");
    await expect(failure).rejects.not.toThrow("credential-sentinel");
  });

  it("does not write token refresh failures to stderr", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (): Promise<Response> => {
        return new Response(
          JSON.stringify({
            error: {
              message: "credential-sentinel",
              type: "invalid_request_error",
            },
          }),
          {
            status: 401,
            statusText: "Unauthorized",
            headers: { "Content-Type": "application/json" },
          },
        );
      }),
    );

    const refreshFailure = openaiCodexOAuth.refresh({
      type: "oauth",
      access: "invalid-access-token",
      refresh: "invalid-refresh-token",
      expires: 0,
    });
    await expect(refreshFailure).rejects.toThrow("OpenAI Codex token refresh failed (HTTP 401)");
    await expect(refreshFailure).rejects.not.toThrow("credential-sentinel");
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("refreshes with JSON and preserves fields omitted by the current token endpoint", async () => {
    const expiresAtSeconds = Math.floor(Date.now() / 1000) + 3600;
    const accessToken = createAccessToken("account-refresh", expiresAtSeconds);
    let refreshInit: RequestInit | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit): Promise<Response> => {
        expect(getUrl(input)).toBe("https://auth.openai.com/oauth/token");
        refreshInit = init;
        return jsonResponse({ access_token: accessToken });
      }),
    );

    await expect(
      openaiCodexOAuth.refresh({
        type: "oauth",
        access: "old-access-token",
        refresh: "preserved-refresh-token",
        expires: 0,
        accountId: "account-refresh",
      }),
    ).resolves.toMatchObject({
      access: accessToken,
      refresh: "preserved-refresh-token",
      expires: expiresAtSeconds * 1000,
      accountId: "account-refresh",
    });

    expect(refreshInit?.method).toBe("POST");
    expect(refreshInit?.headers).toMatchObject({
      "Content-Type": "application/x-www-form-urlencoded",
    });
    const refreshParams = new URLSearchParams(getBodyText(refreshInit?.body));
    expect(refreshParams.get("grant_type")).toBe("refresh_token");
    expect(refreshParams.get("refresh_token")).toBe("preserved-refresh-token");
    expect(refreshParams.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
  });
});
