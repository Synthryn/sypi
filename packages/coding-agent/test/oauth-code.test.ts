import { describe, expect, it } from "vitest";
import {
  authCodeLogin,
  pastedCallbackWaiter,
  refreshAuthCodeTokens,
  type AuthCodeCallbackResult,
} from "../src/core/oauth-code.ts";

const REDIRECT_URI = "http://127.0.0.1:8976/callback";

/** RFC 5737 documentation address, never assigned to an interface, so a bind
 *  attempt fails locally without touching the network. */
const UNBINDABLE_REDIRECT = "http://192.0.2.1:8976/callback";

const PASTE_PROMPT =
  "paste the authorization code, or the full redirect url your browser landed on";

function waitPasted(answer: string, expectedState: string): Promise<AuthCodeCallbackResult> {
  return pastedCallbackWaiter(() => answer)(REDIRECT_URI, expectedState);
}

/** Headers land immediately, but the body stream never yields, so only the
 *  request deadline can settle the json() read. */
const stalledBodyFetch: typeof fetch = async () =>
  new Response(new ReadableStream({ start: () => {} }), { status: 200 });

/** Yields far more microtask turns than the paste path needs to settle, with no
 *  timer involved, so "still pending" is a fact rather than a race. */
async function drainMicrotasks(): Promise<void> {
  await Promise.all([Promise.resolve(), Promise.resolve(), Promise.resolve()]);
  await Promise.resolve();
  await Promise.resolve();
}

describe("core/oauth-code paste fallback", () => {
  it("reads a pasted redirect url the way the loopback waiter reads a request", async () => {
    const result = await waitPasted(`${REDIRECT_URI}?code=abc123&state=st-1&extra=ignored`, "st-1");
    expect(result).toEqual({ code: "abc123", state: "st-1" });
  });

  it("carries a pasted error back as the loopback waiter would", async () => {
    const result = await waitPasted(
      `${REDIRECT_URI}?error=access_denied&error_description=user%20said%20no`,
      "st-1",
    );
    expect(result).toEqual({ error: "access_denied", errorDescription: "user said no" });
  });

  it("adopts the expected state for a bare pasted code", async () => {
    expect(await waitPasted("  abc123  ", "st-1")).toEqual({ code: "abc123", state: "st-1" });
  });

  it("keeps a pasted state verbatim, so a mismatch still reaches the login", async () => {
    expect(await waitPasted(`${REDIRECT_URI}?code=abc&state=other`, "st-1")).toEqual({
      code: "abc",
      state: "other",
    });
  });

  it("asks for the code and refuses an empty answer", async () => {
    const asked: string[] = [];
    const wait = pastedCallbackWaiter((prompt) => {
      asked.push(prompt.message);
      return "";
    });
    await expect(wait(REDIRECT_URI, "st-1")).rejects.toMatchObject({
      name: "OAuthError",
      code: "no_code",
    });
    expect(asked).toEqual([PASTE_PROMPT]);
  });

  it("leaves the loopback in charge when the host has no input surface", async () => {
    const pending = pastedCallbackWaiter(() => undefined)(REDIRECT_URI, "st-1");
    const outcome = await Promise.race([
      pending.then(
        () => "settled",
        () => "settled",
      ),
      drainMicrotasks().then(() => "pending"),
    ]);
    expect(outcome).toBe("pending");
  });

  it("completes a login from a pasted code when the loopback cannot bind", async () => {
    const sent: string[] = [];
    const tokens = await authCodeLogin({
      authUrl: "https://provider.example/authorize",
      tokenUrl: "https://provider.example/token",
      clientId: "first-party-client",
      redirectUri: UNBINDABLE_REDIRECT,
      random: (size) => Buffer.alloc(size, 7),
      now: () => 0,
      onAuthUrl: () => {},
      promptForCode: () => "pasted-code",
      fetchImpl: async (_input, init) => {
        // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
        sent.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ access_token: "acc", expires_in: 60 }), {
          status: 200,
        });
      },
    });
    expect(tokens).toEqual({ access: "acc", expires: 60_000 });
    expect(sent[0]).toContain("code=pasted-code");
  });

  it("times out a stalled refresh instead of hanging on the token endpoint", async () => {
    let signal: AbortSignal | undefined;
    const stalledFetch: typeof fetch = (_input, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {}); // hung connection: never settles
    };
    await expect(
      refreshAuthCodeTokens({
        tokenUrl: "https://provider.example/token",
        clientId: "first-party-client",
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
      refreshAuthCodeTokens({
        tokenUrl: "https://provider.example/token",
        clientId: "first-party-client",
        refreshToken: "old-ref",
        fetchImpl: stalledBodyFetch,
        now: () => 0,
        timeoutMs: 25,
      }),
    ).rejects.toMatchObject({ name: "OAuthError", code: "timeout" });
  });
});
