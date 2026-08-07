import { describe, expect, it } from "vitest";
import { deviceLogin, OAuthError, refreshTokens } from "../src/core/oauth-device.ts";

interface ScriptedResponse {
  status: number;
  body: Record<string, unknown>;
}

function scriptedFetch(script: ScriptedResponse[], seen: string[]): typeof fetch {
  return async (input, init) => {
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    seen.push(`${String(input)} ${String(init?.body ?? "")}`);
    const next = script.shift();
    if (next === undefined) throw new Error("scripted fetch exhausted");
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
}

/** Headers land immediately, but the body stream never yields, so only the
 *  request deadline can settle the json() read. */
const stalledBodyFetch: typeof fetch = async () =>
  new Response(new ReadableStream({ start: () => {} }), { status: 200 });

const START: ScriptedResponse = {
  status: 200,
  body: {
    device_code: "dev-123",
    user_code: "ABCD-EFGH",
    verification_uri: "https://x.ai/activate",
    interval: 1,
    expires_in: 900,
  },
};

describe("core/oauth-device", () => {
  it("runs the full RFC-8628 flow: pending -> slow_down -> tokens", async () => {
    const seen: string[] = [];
    const fetchImpl = scriptedFetch(
      [
        START,
        { status: 400, body: { error: "authorization_pending" } },
        { status: 400, body: { error: "slow_down" } },
        {
          status: 200,
          body: { access_token: "acc", refresh_token: "ref", expires_in: 3600 },
        },
      ],
      seen,
    );
    const sleeps: number[] = [];
    let codeShown = "";
    const tokens = await deviceLogin({
      deviceAuthUrl: "https://x.ai/device",
      tokenUrl: "https://x.ai/token",
      clientId: "grok-cli",
      scopes: ["chat"],
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      now: () => 0,
      onCode: (info) => {
        codeShown = `${info.userCode} ${info.verificationUri}`;
      },
    });
    expect(tokens).toEqual({ access: "acc", refresh: "ref", expires: 3_600_000 });
    expect(codeShown).toBe("ABCD-EFGH https://x.ai/activate");
    expect(sleeps[0]).toBe(1000);
    expect(sleeps[2]).toBe(6000);
    expect(seen[0]).toContain("client_id=grok-cli");
    expect(seen[0]).toContain("scope=chat");
    expect(seen[1]).toContain("device_code=dev-123");
  });

  it("throws OAuthError on access_denied", async () => {
    const fetchImpl = scriptedFetch([START, { status: 400, body: { error: "access_denied" } }], []);
    await expect(
      deviceLogin({
        deviceAuthUrl: "https://x.ai/device",
        tokenUrl: "https://x.ai/token",
        clientId: "grok-cli",
        fetchImpl,
        sleep: async () => {},
        now: () => 0,
      }),
    ).rejects.toMatchObject({ name: "OAuthError", code: "access_denied" });
  });

  it("expires when the device code deadline passes", async () => {
    let clock = 0;
    const fetchImpl = scriptedFetch(
      [
        { ...START, body: { ...START.body, expires_in: 2, interval: 1 } },
        { status: 400, body: { error: "authorization_pending" } },
      ],
      [],
    );
    await expect(
      deviceLogin({
        deviceAuthUrl: "https://x.ai/device",
        tokenUrl: "https://x.ai/token",
        clientId: "grok-cli",
        fetchImpl,
        sleep: async () => {
          clock += 1500;
        },
        now: () => clock,
      }),
    ).rejects.toMatchObject({ code: "expired_token" });
  });

  it("times out a stalled refresh instead of hanging on the token endpoint", async () => {
    let signal: AbortSignal | undefined;
    const stalledFetch: typeof fetch = (_input, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {}); // hung connection: never settles
    };
    await expect(
      refreshTokens({
        tokenUrl: "https://x.ai/token",
        clientId: "grok-cli",
        refreshToken: "old-ref",
        fetchImpl: stalledFetch,
        now: () => 0,
        timeoutMs: 25,
      }),
    ).rejects.toMatchObject({ name: "OAuthError", code: "timeout" });
    expect(signal?.aborted).toBe(true);
  });

  it("times out when the token body stalls after headers arrive", async () => {
    await expect(
      refreshTokens({
        tokenUrl: "https://x.ai/token",
        clientId: "grok-cli",
        refreshToken: "old-ref",
        fetchImpl: stalledBodyFetch,
        now: () => 0,
        timeoutMs: 25,
      }),
    ).rejects.toMatchObject({ name: "OAuthError", code: "timeout" });
  });

  it("refreshes tokens, keeping the old refresh token when omitted", async () => {
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: "acc2", expires_in: 60 } }],
      [],
    );
    const tokens = await refreshTokens({
      tokenUrl: "https://x.ai/token",
      clientId: "grok-cli",
      refreshToken: "old-ref",
      fetchImpl,
      now: () => 0,
    });
    expect(tokens).toEqual({ access: "acc2", refresh: "old-ref", expires: 60_000 });
    expect(OAuthError.name).toBe("OAuthError");
  });
});
