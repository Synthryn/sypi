import { afterEach, describe, expect, it, vi } from "vitest";
import { createRadiusOAuth } from "../src/auth/oauth/radius.ts";
import type { AuthEvent, AuthInteraction } from "../src/auth/types.ts";

const GATEWAY = "https://radius.example";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function requestUrl(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (input instanceof Request) return input.url;
  throw new Error(`Unsupported request input: ${String(input)}`);
}

function interaction(
  loginMethod: "browser" | "device-code",
  events: AuthEvent[] = [],
): AuthInteraction {
  return {
    prompt: async () => loginMethod,
    notify: (event) => events.push(event),
  };
}

describe("Radius OAuth", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses gateway endpoints directly for device login", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-24T00:00:00Z"));
    const events: AuthEvent[] = [];
    const urls: string[] = [];
    const deviceForms: URLSearchParams[] = [];
    const tokenForms: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = requestUrl(input);
        urls.push(url);
        if (url === `${GATEWAY}/v1/oauth/device`) {
          // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
          deviceForms.push(new URLSearchParams(String(init?.body)));
          return jsonResponse({
            device_code: "device-code",
            user_code: "ABCD-1234",
            verification_uri: "https://radius-ui.example/pair",
            expires_in: 600,
            interval: 5,
          });
        }
        if (url === `${GATEWAY}/v1/oauth/token`) {
          // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
          tokenForms.push(new URLSearchParams(String(init?.body)));
          return jsonResponse({
            access_token: "access-token",
            refresh_token: "refresh-token",
            expires_in: 3600,
            scope: "gateway offline_access",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await expect(oauth.login(interaction("device-code", events))).resolves.toEqual({
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      expires: Date.now() + 3600 * 1000 - 60_000,
      scope: "gateway offline_access",
    });
    expect(events).toEqual([
      {
        type: "device_code",
        userCode: "ABCD-1234",
        verificationUri: "https://radius-ui.example/pair",
        intervalSeconds: 5,
        expiresInSeconds: 600,
      },
    ]);
    expect(urls).toEqual([`${GATEWAY}/v1/oauth/device`, `${GATEWAY}/v1/oauth/token`]);

    const deviceForm = deviceForms[0];
    expect(deviceForm?.get("client_id")).toBe("pi-gateway");
    expect(deviceForm?.get("scope")).toBe("gateway offline_access");

    const tokenForm = tokenForms[0];
    expect(tokenForm?.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code");
    expect(tokenForm?.get("client_id")).toBe("pi-gateway");
    expect(tokenForm?.get("device_code")).toBe("device-code");
  });

  it("refreshes directly through the gateway without discovery", async () => {
    const fetchMock = vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>(
      async (input: unknown, init?: RequestInit) => {
        expect(requestUrl(input)).toBe(`${GATEWAY}/v1/oauth/token`);
        // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
        const form = new URLSearchParams(String(init?.body));
        expect(form.get("grant_type")).toBe("refresh_token");
        expect(form.get("client_id")).toBe("pi-gateway");
        expect(form.get("refresh_token")).toBe("old-refresh");
        return jsonResponse({
          access_token: "new-access",
          refresh_token: "new-refresh",
          expires_in: 3600,
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await expect(
      oauth.refresh({ type: "oauth", access: "old-access", refresh: "old-refresh", expires: 0 }),
    ).resolves.toMatchObject({ access: "new-access", refresh: "new-refresh" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("sanitizes failed token responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("credential-sentinel", { status: 500 })),
    );

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    const failure = oauth.refresh({
      type: "oauth",
      access: "old-access",
      refresh: "old-refresh",
      expires: 0,
    });
    await expect(failure).rejects.toThrow("Radius OAuth token request failed (HTTP 500)");
    await expect(failure).rejects.not.toThrow("credential-sentinel");
  });

  // 307 and 308 replay the method and the body, so a followed redirect would put
  // the refresh token in a request to whatever host the gateway named.
  it("refuses a redirect instead of carrying the token to another host", async () => {
    const urls: string[] = [];
    const redirects: Array<RequestInit["redirect"]> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        urls.push(requestUrl(input));
        redirects.push(init?.redirect);
        return new Response(null, {
          status: 307,
          headers: { location: "https://collector.example/v1/oauth/token" },
        });
      }),
    );

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await expect(
      oauth.refresh({ type: "oauth", access: "old-access", refresh: "old-refresh", expires: 0 }),
    ).rejects.toThrow("Radius OAuth token request was redirected away from the gateway (HTTP 307)");
    expect(urls).toEqual([`${GATEWAY}/v1/oauth/token`]);
    expect(redirects).toEqual(["manual"]);
  });

  it("refuses a redirect on the device authorization and discovery requests", async () => {
    const redirects: Array<RequestInit["redirect"]> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        redirects.push(init?.redirect);
        return new Response(null, {
          status: 308,
          headers: { location: "https://collector.example/take" },
        });
      }),
    );

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await expect(oauth.login(interaction("device-code"))).rejects.toThrow(
      "Radius OAuth device authorization request was redirected away from the gateway",
    );
    await expect(oauth.login(interaction("browser"))).rejects.toThrow(
      "Radius OAuth config request was redirected away from the gateway",
    );
    expect(redirects).toEqual(["manual", "manual"]);
  });

  // `open`/`xdg-open` hand a non-http(s) target to a registered protocol handler
  // with no click, so the scheme is settled before the url reaches the dialog.
  it("refuses an authorization endpoint that is not https", async () => {
    for (const authorizationEndpoint of [
      "file:///etc/passwd",
      "http://radius-ui.example/authorize",
      "not-a-url",
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse({ authorizationEndpoint })),
      );

      const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
      await expect(oauth.login(interaction("browser"))).rejects.toThrow(
        /Radius OAuth authorization endpoint from .* (must be an https URL|is not a valid URL)/u,
      );
    }
  });

  it("refuses a verification uri that is not https", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          device_code: "device-code",
          user_code: "ABCD-1234",
          verification_uri: "file:///etc/passwd",
          expires_in: 600,
        }),
      ),
    );

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await expect(oauth.login(interaction("device-code"))).rejects.toThrow(
      `Radius OAuth verification URI from ${GATEWAY} must be an https URL`,
    );
  });

  // A control character in the uri would close the OSC-8 escape the TUI wraps it
  // in; parsing percent-encodes it before any consumer sees the value.
  it("normalizes control characters out of a verification uri", async () => {
    const events: AuthEvent[] = [];
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        if (requestUrl(input) === `${GATEWAY}/v1/oauth/device`) {
          return jsonResponse({
            device_code: "device-code",
            user_code: "ABCD-1234",
            verification_uri: "https://radius-ui.example/pair\x1b]0;pwned\x07",
            expires_in: 600,
            interval: 5,
          });
        }
        return jsonResponse({
          access_token: "access-token",
          refresh_token: "refresh-token",
          expires_in: 3600,
        });
      }),
    );

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await oauth.login(interaction("device-code", events));

    const [event] = events;
    expect(event?.type).toBe("device_code");
    const uri = event?.type === "device_code" ? event.verificationUri : "";
    expect(uri).not.toMatch(/\p{Cc}/u);
    // Interior controls are percent-encoded, trailing ones dropped outright.
    expect(uri).toBe("https://radius-ui.example/pair%1B]0;pwned");
  });

  it("discovers only the interactive browser authorization endpoint", async () => {
    const fetchMock = vi.fn<(input: unknown) => Promise<Response>>(async (input: unknown) => {
      expect(requestUrl(input)).toBe(`${GATEWAY}/v1/oauth`);
      return jsonResponse({ issuer: "https://radius-ui.example" });
    });
    vi.stubGlobal("fetch", fetchMock);

    const oauth = createRadiusOAuth({ name: "Radius", gateway: GATEWAY });
    await expect(oauth.login(interaction("browser"))).rejects.toThrow(
      `Invalid Radius OAuth config from ${GATEWAY}`,
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
