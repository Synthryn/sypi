import { describe, expect, it } from "vitest";
import { json, routeFixture } from "../../../../helpers/provider-route-fixture.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";
import { CredentialStore } from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const binding = { provider: "anthropic", accountId: "work", model: "m", kind: "messages" };
const YEAR = 31_536_000;

function harness(respond: () => Response) {
  const box = routeFixture(() => new Response(null, { status: 500 }));
  const seen: { url: string; body: Record<string, string> }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(init.body as string) as Record<string, string> });
    return respond();
  }) as unknown as typeof fetch;
  const auth = new ProviderAuth(new CredentialStore(box.state, box.workspace), fetcher, () => NOW);
  return { auth, seen };
}

describe("anthropic one-year token sign-in", () => {
  it("asks for the narrow scopes and a one-year lifetime, and stores a token that cannot refresh", async () => {
    const { auth, seen } = harness(() => json({ access_token: "year-token-1", expires_in: YEAR }));
    const challenge = await auth.begin("owner", "anthropic", binding, "long-lived");
    const url = new URL(challenge.url);
    expect(url.searchParams.get("scope")).toBe("user:inference user:profile");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:54545/callback");
    const state = url.searchParams.get("state") ?? "";

    const record = await auth.finish(
      "owner",
      challenge.loginId,
      `http://localhost:54545/callback?code=abc&state=${state}`,
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/oauth/token");
    expect(seen[0]?.body).toMatchObject({
      grant_type: "authorization_code",
      code: "abc",
      expires_in: String(YEAR),
      redirect_uri: "http://localhost:54545/callback",
    });
    expect(record.secret).toEqual({
      type: "oauth",
      accessToken: "year-token-1",
      refreshToken: "",
      expiresAt: NOW + YEAR * 1000,
    });
  });

  it("refuses to refresh an expired one-year token instead of calling the token endpoint", async () => {
    const { auth, seen } = harness(() => json({}));
    const stored = auth.store.save(binding, {
      type: "oauth",
      accessToken: "year-token-1",
      refreshToken: "",
      expiresAt: NOW - 1,
    });
    await expect(auth.credential(stored.id)).rejects.toThrow(/sign in again/u);
    expect(seen).toHaveLength(0);
  });

  it("keeps the usual sign-in on the refreshing grant", async () => {
    const { auth } = harness(() => json({}));
    const challenge = await auth.begin("owner", "anthropic", binding);
    expect(new URL(challenge.url).searchParams.get("scope")).toBe(
      "org:create_api_key user:profile user:inference",
    );
  });
});
