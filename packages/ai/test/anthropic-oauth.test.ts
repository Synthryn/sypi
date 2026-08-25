import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropicOAuth } from "../src/auth/oauth/anthropic.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe.sequential("Anthropic subscription OAuth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exchanges a manually pasted code through the native flow", async () => {
    const requests: Array<{ body: Record<string, string>; headers: Headers }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        expect(String(input)).toBe("https://api.anthropic.com/v1/oauth/token");
        requests.push({
          body: JSON.parse(typeof init?.body === "string" ? init.body : "") as Record<
            string,
            string
          >,
          headers: new Headers(init?.headers),
        });
        return jsonResponse({
          access_token: "sk-ant-oat01-access",
          refresh_token: "refresh-token",
          expires_in: 3600,
        });
      }),
    );

    const events: string[] = [];
    const credential = await anthropicOAuth.login({
      prompt: async (prompt) => {
        expect(prompt.type).toBe("manual_code");
        return "authorization-code";
      },
      notify: (event) => {
        if (event.type === "auth_url") events.push(event.url);
      },
    });

    expect(credential).toMatchObject({
      type: "oauth",
      access: "sk-ant-oat01-access",
      refresh: "refresh-token",
    });
    expect(events).toHaveLength(1);
    expect(new URL(events[0] ?? "").origin).toBe("https://claude.ai");
    expect(requests[0]?.body).toMatchObject({
      grant_type: "authorization_code",
      client_id: "9d1c250a-e61b-4d99-88ed-594dd1962f5e",
      code: "authorization-code",
    });
  });

  it("refreshes without losing the existing refresh token", async () => {
    let request: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        request = init;
        return jsonResponse({ access_token: "sk-ant-oat01-new", expires_in: 1800 });
      }),
    );

    const credential = await anthropicOAuth.refresh({
      type: "oauth",
      access: "sk-ant-oat01-old",
      refresh: "refresh-token",
      expires: 0,
    });

    expect(credential).toMatchObject({
      type: "oauth",
      access: "sk-ant-oat01-new",
      refresh: "refresh-token",
    });
    expect(new Headers(request?.headers).get("anthropic-beta")).toBe("oauth-2025-04-20");
  });
});
