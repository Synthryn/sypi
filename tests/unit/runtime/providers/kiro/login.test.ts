import { describe, expect, it } from "vitest";
import {
  KIRO_SOCIAL_DEFAULT_PROFILE_ARN,
  KiroAuthError,
  beginKiroLogin,
  decodeKiroLogin,
  encodeKiroLogin,
  pollKiroLogin,
  refreshKiroCredential,
  runKiroLogin,
  withKiroProfile,
  type KiroLoginCredential,
  type KiroLoginState,
} from "../../../../../packages/runtime/src/providers/kiro/login.ts";

const NOW = 1_800_000_000_000;
const ARN_A = "arn:aws:codewhisperer:us-east-1:123456789012:profile/AAAA";
const ARN_B = "arn:aws:codewhisperer:eu-central-1:123456789012:profile/BBBB";
const SECRET = "secret-token-value";

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fake(respond: (call: Call) => Response | undefined) {
  const calls: Call[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const call: Call = {
      url: input instanceof Request ? input.url : input.toString(),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
        string,
        unknown
      >,
    };
    calls.push(call);
    return respond(call) ?? new Response("{}", { status: 404 });
  };
  return { calls, deps: { fetch: fetcher, now: () => NOW } };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const oidcState = (
  method: "builder" | "idc" = "builder",
  region = "us-east-1",
): KiroLoginState => ({
  kind: "oidc",
  method,
  oidcRegion: region,
  clientId: "cid",
  clientSecret: "csecret",
  deviceCode: "dcode",
  intervalSeconds: 5,
});

const oidcCredential: KiroLoginCredential = {
  method: "builder",
  accessToken: "old-access",
  refreshToken: "old-refresh",
  expiresAt: 1,
  accountId: "acct",
  region: "us-east-1",
  clientId: "cid",
  clientSecret: "csecret",
  oidcRegion: "us-east-1",
};

function withoutSecret(credential: KiroLoginCredential): KiroLoginCredential {
  const { clientSecret: _secret, ...rest } = credential;
  return rest;
}

describe("beginKiroLogin", () => {
  it("registers a client then starts Builder ID device authorization", async () => {
    const { calls, deps } = fake((call) =>
      call.url.endsWith("/client/register")
        ? json({ clientId: "cid", clientSecret: "csecret" })
        : json({
            deviceCode: "dcode",
            userCode: "ABCD-EFGH",
            verificationUriComplete:
              "https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH",
            interval: 5,
            expiresIn: 600,
          }),
    );
    const { challenge, state } = await beginKiroLogin({ method: "builder" }, deps);
    expect(calls.map((c) => c.url)).toEqual([
      "https://oidc.us-east-1.amazonaws.com/client/register",
      "https://oidc.us-east-1.amazonaws.com/device_authorization",
    ]);
    expect(at(calls, 0).body).toEqual({
      clientName: "Kiro CLI",
      clientType: "public",
      scopes: [
        "codewhisperer:completions",
        "codewhisperer:analysis",
        "codewhisperer:conversations",
      ],
    });
    expect(at(calls, 0).headers["content-type"]).toBe("application/json");
    expect(at(calls, 0).headers["x-amz-user-agent"]).toContain("api/ssooidc/");
    expect(at(calls, 1).body).toEqual({
      clientId: "cid",
      clientSecret: "csecret",
      startUrl: "https://view.awsapps.com/start",
    });
    expect(challenge).toEqual({
      url: "https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH",
      code: "ABCD-EFGH",
      intervalSeconds: 5,
      expiresInSeconds: 600,
    });
    expect(state).toMatchObject({ kind: "oidc", oidcRegion: "us-east-1", deviceCode: "dcode" });
  });

  it("uses the Identity Center start URL and region, and validates them", async () => {
    const { calls, deps } = fake((call) =>
      call.url.endsWith("/client/register")
        ? json({ clientId: "cid", clientSecret: "csecret" })
        : json({
            deviceCode: "d",
            userCode: "U",
            verificationUriComplete: "https://x.example/v",
            interval: 1,
            expiresIn: 60,
          }),
    );
    await beginKiroLogin(
      { method: "idc", startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" },
      deps,
    );
    expect(at(calls, 0).url).toBe("https://oidc.eu-west-1.amazonaws.com/client/register");
    expect(at(calls, 1).body["startUrl"]).toBe("https://corp.awsapps.com/start");
    await expect(
      beginKiroLogin({ method: "idc", startUrl: "http://corp.example", region: "eu-west-1" }, deps),
    ).rejects.toMatchObject({ kind: "invalid-input" });
    await expect(
      beginKiroLogin(
        { method: "idc", startUrl: "https://corp.example", region: "evil.com/x" },
        deps,
      ),
    ).rejects.toMatchObject({ kind: "invalid-input" });
  });

  it("starts the social device flow for Google and GitHub", async () => {
    const { calls, deps } = fake(() =>
      json({
        deviceCode: "sd",
        userCode: "SOC-1",
        verificationUriComplete: "https://app.kiro.dev/device?user_code=SOC-1",
        intervalInMilliseconds: 3000,
        expiresInMilliseconds: 300000,
      }),
    );
    const google = await beginKiroLogin({ method: "google" }, deps);
    await beginKiroLogin({ method: "github" }, deps);
    expect(at(calls, 0).url).toBe(
      "https://prod.us-east-1.auth.desktop.kiro.dev/oauth/device/authorization",
    );
    expect(at(calls, 0).body).toEqual({ clientId: "Kiro-CLI", loginProvider: "Google" });
    expect(at(calls, 1).body).toEqual({ clientId: "Kiro-CLI", loginProvider: "Github" });
    expect(at(calls, 0).headers["user-agent"]).toBe("Kiro-CLI");
    expect(google.challenge).toMatchObject({
      code: "SOC-1",
      intervalSeconds: 3,
      expiresInSeconds: 300,
    });
  });

  it("rejects a non-https verification URL", async () => {
    const { deps } = fake(() =>
      json({
        deviceCode: "sd",
        userCode: "U",
        verificationUriComplete: "javascript:alert(1)",
        intervalInMilliseconds: 1000,
        expiresInMilliseconds: 1000,
      }),
    );
    await expect(beginKiroLogin({ method: "google" }, deps)).rejects.toMatchObject({
      kind: "malformed",
    });
  });
});

describe("pollKiroLogin", () => {
  it("reports pending and widens the interval on slow_down", async () => {
    const answers = [{ error: "authorization_pending" }, { error: "slow_down" }];
    const { calls, deps } = fake(() => json(answers.shift(), 400));
    expect(await pollKiroLogin(oidcState(), deps)).toEqual({
      status: "pending",
      intervalSeconds: 5,
    });
    expect(await pollKiroLogin(oidcState(), deps)).toEqual({
      status: "pending",
      intervalSeconds: 10,
    });
    expect(at(calls, 0).url).toBe("https://oidc.us-east-1.amazonaws.com/token");
    expect(at(calls, 0).body).toEqual({
      clientId: "cid",
      clientSecret: "csecret",
      deviceCode: "dcode",
      grantType: "urn:ietf:params:oauth:grant-type:device_code",
    });
  });

  it("completes Builder ID without listing profiles", async () => {
    const { calls, deps } = fake(() =>
      json({ accessToken: "acc", refreshToken: "ref", expiresIn: 3600 }),
    );
    const result = await pollKiroLogin(oidcState(), deps);
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      status: "complete",
      profiles: [],
      credential: {
        method: "builder",
        accessToken: "acc",
        refreshToken: "ref",
        expiresAt: NOW + 3_600_000,
        region: "us-east-1",
        clientId: "cid",
        clientSecret: "csecret",
        oidcRegion: "us-east-1",
      },
    });
  });

  it("lists profiles for Identity Center and applies a single one", async () => {
    const { calls, deps } = fake((call) =>
      call.url.endsWith("/token")
        ? json({ accessToken: "acc", refreshToken: "ref", expiresIn: 60 })
        : call.url.includes("us-east-1")
          ? json({ profiles: [{ arn: ARN_A, profileName: "Team" }, { arn: "bogus" }] })
          : json({ profiles: [] }),
    );
    const result = await pollKiroLogin(oidcState("idc", "us-east-1"), deps);
    const listing = calls.filter((c) => c.url.startsWith("https://management."));
    expect(listing.map((c) => c.url).toSorted()).toEqual([
      "https://management.eu-central-1.kiro.dev/",
      "https://management.us-east-1.kiro.dev/",
    ]);
    expect(at(listing, 0).headers["x-amz-target"]).toBe(
      "AmazonCodeWhispererService.ListAvailableProfiles",
    );
    expect(at(listing, 0).headers["authorization"]).toBe("Bearer acc");
    expect(result).toMatchObject({
      status: "complete",
      profiles: [{ arn: ARN_A, name: "Team" }],
      credential: { profileArn: ARN_A, profileName: "Team", region: "us-east-1" },
    });
  });

  it("leaves several profiles for the caller to choose", async () => {
    const { deps } = fake((call) =>
      call.url.endsWith("/token")
        ? json({ accessToken: "acc", refreshToken: "ref", expiresIn: 60 })
        : json({ profiles: [{ arn: call.url.includes("us-east-1") ? ARN_A : ARN_B }] }),
    );
    const result = await pollKiroLogin(oidcState("idc"), deps);
    if (result.status !== "complete") throw new Error("expected complete");
    expect(result.profiles).toHaveLength(2);
    expect(result.credential.profileArn).toBeUndefined();
    const chosen = withKiroProfile(result.credential, at(result.profiles, 1));
    expect(chosen).toMatchObject({ profileArn: ARN_B, region: "eu-central-1" });
  });

  it("uses the govcloud regions for a govcloud Identity Center", async () => {
    const { calls, deps } = fake((call) =>
      call.url.endsWith("/token")
        ? json({ accessToken: "acc", refreshToken: "ref", expiresIn: 60 })
        : json({ profiles: [{ arn: "arn:aws-us-gov:codewhisperer:us-gov-west-1:1:profile/G" }] }),
    );
    await pollKiroLogin(oidcState("idc", "us-gov-west-1"), deps);
    expect(calls.slice(1).map((c) => c.url)).toEqual([
      "https://management.us-gov-west-1.kiro.dev/",
      "https://management.us-gov-east-1.kiro.dev/",
    ]);
  });

  it("fails definitively when access is denied or the code expired", async () => {
    const denied = fake(() => json({ error: "access_denied" }, 400));
    await expect(pollKiroLogin(oidcState(), denied.deps)).rejects.toMatchObject({
      kind: "denied",
      definitive: true,
    });
    const expired = fake(() => json({ error: "expired_token" }, 400));
    await expect(pollKiroLogin(oidcState(), expired.deps)).rejects.toMatchObject({
      kind: "expired",
      definitive: true,
    });
  });

  it("polls the social service and falls back to the default profile when none is listed", async () => {
    const state: KiroLoginState = {
      kind: "social",
      method: "github",
      deviceCode: "sd",
      intervalSeconds: 3,
    };
    const answers: Record<string, unknown>[] = [
      { status: "authorization_pending" },
      { status: "slow_down" },
      { accessToken: "acc", refreshToken: "ref", expiresIn: 100 },
    ];
    const { calls, deps } = fake((call) =>
      call.url.endsWith("/oauth/device/poll") ? json(answers.shift()) : json({ profiles: [] }),
    );
    expect(await pollKiroLogin(state, deps)).toEqual({ status: "pending", intervalSeconds: 3 });
    expect(await pollKiroLogin(state, deps)).toEqual({ status: "pending", intervalSeconds: 8 });
    const done = await pollKiroLogin(state, deps);
    expect(at(calls, 0).body).toEqual({ deviceCode: "sd", clientId: "Kiro-CLI" });
    expect(done).toMatchObject({
      status: "complete",
      profiles: [],
      credential: {
        method: "github",
        profileArn: KIRO_SOCIAL_DEFAULT_PROFILE_ARN,
        expiresAt: NOW + 100_000,
      },
    });
  });

  it("prefers the profile ARN the social poll returns", async () => {
    const state: KiroLoginState = {
      kind: "social",
      method: "google",
      deviceCode: "sd",
      intervalSeconds: 3,
    };
    const { calls, deps } = fake(() =>
      json({ accessToken: "acc", refreshToken: "ref", profileArn: ARN_B, expiresIn: 100 }),
    );
    const done = await pollKiroLogin(state, deps);
    expect(calls).toHaveLength(1);
    expect(done).toMatchObject({ credential: { profileArn: ARN_B, region: "eu-central-1" } });
  });

  it("keeps secrets out of failures", async () => {
    const { deps } = fake(() => json({ error: "server_error", accessToken: SECRET }, 500));
    const error = await pollKiroLogin(oidcState(), deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KiroAuthError);
    expect(messageOf(error)).not.toContain(SECRET);
    expect(messageOf(error)).not.toContain("csecret");
    expect(messageOf(error)).not.toContain("dcode");
  });
});

describe("refreshKiroCredential", () => {
  it("refreshes against SSO-OIDC and keeps the refresh token when none is returned", async () => {
    const { calls, deps } = fake(() => json({ accessToken: "new-access", expiresIn: 1800 }));
    const next = await refreshKiroCredential(oidcCredential, deps);
    expect(at(calls, 0).url).toBe("https://oidc.us-east-1.amazonaws.com/token");
    expect(at(calls, 0).body).toEqual({
      grantType: "refresh_token",
      refreshToken: "old-refresh",
      clientId: "cid",
      clientSecret: "csecret",
    });
    expect(next).toMatchObject({
      accessToken: "new-access",
      refreshToken: "old-refresh",
      expiresAt: NOW + 1_800_000,
      accountId: "acct",
      clientSecret: "csecret",
    });
  });

  it("classifies OIDC refresh errors", async () => {
    const invalid = fake(() => json({ __type: "com.amazon#InvalidGrantException" }, 400));
    await expect(refreshKiroCredential(oidcCredential, invalid.deps)).rejects.toMatchObject({
      kind: "refresh",
      definitive: true,
      status: 400,
    });
    const transient = fake(() => json({ error: "temporarily_unavailable" }, 503));
    await expect(refreshKiroCredential(oidcCredential, transient.deps)).rejects.toMatchObject({
      kind: "refresh",
      definitive: false,
    });
  });

  it("refreshes a social login and follows a moved profile", async () => {
    const social: KiroLoginCredential = {
      method: "google",
      accessToken: "old",
      refreshToken: "old-refresh",
      expiresAt: 1,
      accountId: "acct",
      region: "us-east-1",
      profileArn: ARN_A,
    };
    const { calls, deps } = fake(() =>
      json({ accessToken: "new", refreshToken: "new-refresh", expiresIn: 60, profileArn: ARN_B }),
    );
    const next = await refreshKiroCredential(social, deps);
    expect(at(calls, 0).url).toBe("https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken");
    expect(at(calls, 0).body).toEqual({ refreshToken: "old-refresh" });
    expect(next).toMatchObject({
      accessToken: "new",
      refreshToken: "new-refresh",
      profileArn: ARN_B,
      region: "eu-central-1",
    });
  });

  it("treats social 400/401 as definitive and 5xx as retryable, without leaking tokens", async () => {
    const social: KiroLoginCredential = { ...oidcCredential, method: "google", profileArn: ARN_A };
    delete (social as { clientId?: string }).clientId;
    const gone = fake(() => json({ message: SECRET }, 401));
    const error = await refreshKiroCredential(social, gone.deps).catch((e: unknown) => e);
    expect(error).toMatchObject({ definitive: true, status: 401 });
    expect(messageOf(error)).not.toContain(SECRET);
    expect(messageOf(error)).not.toContain("old-refresh");
    const down = fake(() => json({}, 502));
    await expect(refreshKiroCredential(social, down.deps)).rejects.toMatchObject({
      definitive: false,
    });
  });

  it("fails definitively on incomplete refresh state", async () => {
    const { deps } = fake(() => json({}));
    await expect(refreshKiroCredential(withoutSecret(oidcCredential), deps)).rejects.toMatchObject({
      definitive: true,
    });
  });
});

describe("credential codec and runKiroLogin", () => {
  it("round-trips a credential and rejects garbage", () => {
    const credential = withKiroProfile(oidcCredential, { arn: ARN_A, name: "Team" });
    expect(decodeKiroLogin(encodeKiroLogin(credential))).toEqual(credential);
    expect(() => decodeKiroLogin("not json")).toThrow(KiroAuthError);
    expect(() => decodeKiroLogin(JSON.stringify({ ...credential, method: "constructor" }))).toThrow(
      KiroAuthError,
    );
    expect(() => decodeKiroLogin(JSON.stringify({ ...credential, region: "x/y" }))).toThrow(
      KiroAuthError,
    );
  });

  it("drives begin, poll, profile selection to a credential", async () => {
    let polls = 0;
    const { deps } = fake((call) => {
      if (call.url.endsWith("/client/register"))
        return json({ clientId: "cid", clientSecret: "csecret" });
      if (call.url.endsWith("/device_authorization")) {
        return json({
          deviceCode: "d",
          userCode: "U-1",
          verificationUriComplete: "https://x.example/v",
          interval: 2,
          expiresIn: 600,
        });
      }
      if (call.url.endsWith("/token")) {
        return ++polls < 3
          ? json({ error: polls === 1 ? "authorization_pending" : "slow_down" }, 400)
          : json({ accessToken: "acc", refreshToken: "ref", expiresIn: 60 });
      }
      return json({ profiles: [{ arn: call.url.includes("us-east-1") ? ARN_A : ARN_B }] });
    });
    const sleeps: number[] = [];
    const challenges: string[] = [];
    const credential = await runKiroLogin(
      { method: "idc", startUrl: "https://corp.awsapps.com/start", region: "us-east-1" },
      {
        ...deps,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        onChallenge: (c) => challenges.push(c.code),
        selectProfile: async (profiles) => at(profiles, 1),
      },
    );
    expect(challenges).toEqual(["U-1"]);
    expect(sleeps).toEqual([2000, 2000, 7000]);
    expect(credential).toMatchObject({
      profileArn: ARN_B,
      region: "eu-central-1",
      accessToken: "acc",
    });
  });
});

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) throw new Error("expected an Error");
  return error.message;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`missing item ${index}`);
  return item;
}
