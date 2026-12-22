import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import {
  CredentialStore,
  type CredentialBinding,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const GITHUB_TOKEN = `gho_${"a1B2c3D4e5".repeat(4)}`;

interface Call {
  url: string;
  form: URLSearchParams;
  headers: Headers;
}

function setup(respond: (call: Call, index: number) => Response) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-device-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let now = 1_800_000_000_000;
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: input instanceof Request ? input.url : String(input),
      form: new URLSearchParams(typeof init?.body === "string" ? init.body : ""),
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    return respond(call, calls.length - 1);
  };
  const auth = new ProviderAuth(
    new CredentialStore(join(root, "state"), join(root, "workspace")),
    fetcher,
    () => now,
    undefined,
    async (milliseconds) => {
      sleeps.push(milliseconds);
      now += milliseconds;
    },
  );
  return { auth, calls, sleeps, advance: (ms: number) => (now += ms) };
}

const binding = (provider: string): CredentialBinding => ({
  provider,
  accountId: `${provider}-main`,
  model: "m",
  kind: "chat-completions",
  optionsJson: JSON.stringify({ "chat-completions": { service: provider } }),
});
const deviceCodeAnswer = Response.json({
  device_code: "dev-code-1",
  user_code: "WDJB-MJHT",
  verification_uri: "https://github.com/login/device",
  expires_in: 900,
  interval: 5,
});

describe("device login", () => {
  it("shows the user code, waits through pending and slow_down, and stores the token", async () => {
    const { auth, calls, sleeps } = setup((call, index) => {
      if (call.url.endsWith("/device/code")) return deviceCodeAnswer.clone();
      if (index === 1) return Response.json({ error: "authorization_pending" });
      if (index === 2) return Response.json({ error: "slow_down", interval: 10 });
      return Response.json({ access_token: GITHUB_TOKEN, token_type: "bearer" });
    });
    const challenge = await auth.begin("ui", "github-copilot", binding("github-copilot"));
    expect(challenge).toMatchObject({
      url: "https://github.com/login/device",
      userCode: "WDJB-MJHT",
      callbackListening: false,
    });
    expect(calls[0]?.form.get("client_id")).toBeTruthy();
    const record = await auth.finish("ui", challenge.loginId, "");
    expect(record.secret).toMatchObject({ type: "oauth", accessToken: GITHUB_TOKEN });
    expect(calls.slice(1).map((call) => call.form.get("device_code"))).toEqual([
      "dev-code-1",
      "dev-code-1",
      "dev-code-1",
    ]);
    // 5 s as asked, then the provider's slow_down raises the interval to 10 s.
    expect(sleeps).toEqual([5000, 5000, 10_000]);
    expect(auth.accounts()).toEqual([
      expect.objectContaining({ provider: "github-copilot", billing: "subscription" }),
    ]);
  });

  it("refuses a denied or expired code without leaking provider text", async () => {
    const { auth } = setup((call) =>
      call.url.endsWith("/device/code")
        ? deviceCodeAnswer.clone()
        : Response.json({ error: "access_denied", error_description: GITHUB_TOKEN }),
    );
    const challenge = await auth.begin("ui", "github-copilot", binding("github-copilot"));
    const failure = await auth.finish("ui", challenge.loginId, "").catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain(GITHUB_TOKEN);
    expect((failure as Error).message).toBe(
      "Provider login failed (the sign-in was denied); login again",
    );
    expect(auth.accounts()).toEqual([]);
  });

  it("does not start when the host answers something that is not a device code", async () => {
    const { auth } = setup(() => Response.json({ error: "incorrect_client_credentials" }));
    await expect(auth.begin("ui", "kimi-code", binding("kimi-code"))).rejects.toThrow(
      "could not start",
    );
  });

  it("cancelling a pending login stops its poll", async () => {
    const { auth } = setup((call) =>
      call.url.endsWith("device_authorization")
        ? Response.json({
            device_code: "d",
            user_code: "K-1",
            verification_uri: "https://auth.kimi.com/device",
            expires_in: 900,
            interval: 5,
          })
        : Response.json({ error: "authorization_pending" }),
    );
    const challenge = await auth.begin("ui", "kimi-code", binding("kimi-code"));
    auth.cancel("ui", challenge.loginId);
    await expect(auth.finish("ui", challenge.loginId, "")).rejects.toThrow("expired");
  });

  it("refreshes a rotating plan token with the stored refresh token once it expires", async () => {
    const { auth, calls, advance } = setup((call) => {
      if (call.url.endsWith("device_authorization"))
        return Response.json({
          device_code: "d",
          user_code: "K-1",
          verification_uri_complete: "https://auth.kimi.com/device?user_code=K-1",
          expires_in: 900,
          interval: 1,
        });
      if (call.form.get("grant_type") === "refresh_token")
        return Response.json({ access_token: "new-access", expires_in: 3600 });
      return Response.json({ access_token: "old-access", refresh_token: "r-1", expires_in: 3600 });
    });
    const challenge = await auth.begin("ui", "kimi-code", binding("kimi-code"));
    expect(challenge.url).toBe("https://auth.kimi.com/device?user_code=K-1");
    const saved = await auth.finish("ui", challenge.loginId, "");
    expect((await auth.credential(saved.id)).revision).toBe(saved.revision);
    advance(3600_000);
    const refreshed = await auth.credential(saved.id);
    expect(refreshed.secret).toMatchObject({
      type: "oauth",
      accessToken: "new-access",
      refreshToken: "r-1",
    });
    expect(calls.at(-1)?.form.get("refresh_token")).toBe("r-1");
  });

  it("keeps a non-rotating token and never calls the host to refresh it", async () => {
    const { auth, calls } = setup((call) =>
      call.url.endsWith("/device/code")
        ? deviceCodeAnswer.clone()
        : Response.json({ access_token: GITHUB_TOKEN }),
    );
    const challenge = await auth.begin("ui", "github-copilot", binding("github-copilot"));
    const saved = await auth.finish("ui", challenge.loginId, "");
    const before = calls.length;
    const again = await auth.credential(saved.id, GITHUB_TOKEN);
    expect(again.secret).toMatchObject({ accessToken: GITHUB_TOKEN });
    expect(calls).toHaveLength(before);
  });

  it("signs in to Codex by device code and names the account from the identity token", async () => {
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "acct_42" } };
    const idToken = `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
    let polls = 0;
    const { auth, calls } = setup((call) => {
      if (call.url.endsWith("/usercode"))
        return Response.json({ device_auth_id: "dev-1", user_code: "ABCD-EFGH", interval: "5" });
      if (call.url.endsWith("/deviceauth/token"))
        return ++polls < 2
          ? new Response("", { status: 403 })
          : Response.json({ authorization_code: "auth-1", code_verifier: "ver-1" });
      return Response.json({
        access_token: "access-token-1234",
        refresh_token: "refresh-token-1234",
        expires_in: 3600,
        id_token: idToken,
      });
    });
    const challenge = await auth.begin("ui", "openai-codex", binding("openai-codex"), "device");
    expect(challenge).toMatchObject({ userCode: "ABCD-EFGH", callbackListening: false });
    const record = await auth.finish("ui", challenge.loginId, "");
    expect(record.binding.accountId).toBe("acct_42");
    expect(polls).toBe(2);
    expect(calls.at(-1)?.form.get("code_verifier")).toBe("ver-1");
    expect(calls.at(-1)?.form.get("redirect_uri")).toBe(
      "https://auth.openai.com/deviceauth/callback",
    );
  });

  it("signs in to xAI Grok by device code like any plan provider", async () => {
    const { auth, calls } = setup((call) =>
      call.url.endsWith("/oauth2/device/code")
        ? Response.json({
            device_code: "d",
            user_code: "XAI-1",
            verification_uri: "https://accounts.x.ai/device",
            expires_in: 900,
          })
        : Response.json({ access_token: "xat", refresh_token: "xrt", expires_in: 3600 }),
    );
    const challenge = await auth.begin("ui", "xai-oauth", binding("xai-oauth"));
    expect(challenge.userCode).toBe("XAI-1");
    const record = await auth.finish("ui", challenge.loginId, "");
    expect(record.secret).toMatchObject({ type: "oauth", accessToken: "xat" });
    expect(calls[0]?.form.get("scope")).toContain("grok-cli:access");
  });
});
