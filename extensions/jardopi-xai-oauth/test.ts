import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resetExtConfigWarnings } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  buildXaiOAuth,
  DEFAULT_CLIENT_ID,
  GROK_USER_AGENT,
  resolveClientId,
  XAI_DEVICE_AUTH_URL,
  XAI_TOKEN_URL,
} from "./index.ts";

/** Write a `providers` block into the harness home's active ("personal") profile. */
function writeProvidersProfile(home: string, providers: Record<string, unknown>): void {
  const dir = join(home, "jardopi", "profiles");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "personal.json"), JSON.stringify({ providers }), "utf8");
}

interface ScriptedResponse {
  status: number;
  body: Record<string, unknown>;
}

function scriptedFetch(script: ScriptedResponse[], seen: string[]): typeof fetch {
  return async (input) => {
    seen.push(String(input));
    const next = script.shift();
    if (next === undefined) throw new Error("scripted fetch exhausted");
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
}

import { deviceLogin, refreshTokens } from "../../core/oauth-device.ts";

function deps(fetchImpl: typeof fetch): Parameters<typeof buildXaiOAuth>[0] {
  return {
    deviceLogin,
    refreshTokens,
    clientId: "grok-cli",
    fetchImpl,
    sleep: async () => {},
    now: () => 0,
  };
}

describe("jardopi-xai-oauth", () => {
  afterEach(() => {
    delete process.env["XAI_OAUTH_CLIENT_ID"];
  });

  it("pins endpoints to *.x.ai and never presents jardopi", () => {
    expect(XAI_DEVICE_AUTH_URL.startsWith("https://accounts.x.ai/")).toBe(true);
    expect(XAI_TOKEN_URL.startsWith("https://accounts.x.ai/")).toBe(true);
    expect(GROK_USER_AGENT).toContain("grok-cli");
    expect(GROK_USER_AGENT).not.toContain("jardopi");
  });

  it("resolves the client id from the profile, with the env as an override", () => {
    const h = createHarness();
    // No profile, no env → the built-in default.
    expect(resolveClientId()).toBe(DEFAULT_CLIENT_ID);
    // A profile value is honored as the base.
    writeProvidersProfile(h.home, { xai: { clientId: "profile-id" } });
    expect(resolveClientId()).toBe("profile-id");
    // The env var overrides the profile base when set.
    process.env["XAI_OAUTH_CLIENT_ID"] = "env-id";
    expect(resolveClientId()).toBe("env-id");
  });

  it("warns and falls back to the default on a mistyped clientId", () => {
    const h = createHarness();
    resetExtConfigWarnings();
    writeProvidersProfile(h.home, { xai: { clientId: 123 } });
    const warned: string[] = [];
    expect(resolveClientId(undefined, (message) => warned.push(message))).toBe(DEFAULT_CLIENT_ID);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("providers.xai.clientId");
  });

  it("surfaces a mistyped clientId to the user once at session start", async () => {
    const h = createHarness();
    resetExtConfigWarnings();
    writeProvidersProfile(h.home, { xai: { clientId: 123 } });
    await h.load(extension);
    await h.emit("session_start", {});
    const warning = h.notifications.find((n) => n.message.includes("providers.xai.clientId"));
    expect(warning?.level).toBe("warning");
  });

  it("runs the device-code login and surfaces the code + URL", async () => {
    const seen: string[] = [];
    const fetchImpl = scriptedFetch(
      [
        {
          status: 200,
          body: {
            device_code: "dev-1",
            user_code: "WXYZ-1234",
            verification_uri: "https://x.ai/activate",
            verification_uri_complete: "https://x.ai/activate?code=WXYZ-1234",
            interval: 1,
            expires_in: 600,
          },
        },
        { status: 200, body: { access_token: "acc", refresh_token: "ref", expires_in: 3600 } },
      ],
      seen,
    );
    const oauth = buildXaiOAuth(deps(fetchImpl));
    const shown: string[] = [];
    const prompts: string[] = [];
    const creds = await oauth.login({
      onAuth: (info) => shown.push(info.url),
      onPrompt: (info) => {
        prompts.push(info.message);
      },
    });
    expect(creds).toEqual({ access: "acc", refresh: "ref", expires: 3_600_000 });
    expect(shown[0]).toBe("https://x.ai/activate?code=WXYZ-1234");
    expect(prompts[0]).toContain("WXYZ-1234");
    expect(oauth.getApiKey(creds)).toBe("acc");
    expect(seen[0]).toContain("accounts.x.ai");
  });

  it("refreshes tokens and no-ops when there is no refresh token", async () => {
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: "acc2", expires_in: 60 } }],
      [],
    );
    const oauth = buildXaiOAuth(deps(fetchImpl));
    const refreshed = await oauth.refreshToken({ access: "old", refresh: "r" });
    expect(refreshed.access).toBe("acc2");
    const unchanged = await oauth.refreshToken({ access: "only" });
    expect(unchanged).toEqual({ access: "only" });
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});
