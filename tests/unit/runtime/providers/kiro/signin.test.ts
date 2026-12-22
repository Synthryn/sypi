import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, afterAll } from "vitest";
import { parseProviderAuthRequest } from "../../../../../packages/protocol/src/provider-auth-contract.ts";
import {
  CredentialStore,
  type CredentialBinding,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";
import { decodeKiroLogin } from "../../../../../packages/runtime/src/providers/kiro/login.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const ARN = "arn:aws:codewhisperer:us-east-1:123456789012:profile/AAAA";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const open: ProviderAuth[] = [];
afterEach(() => {
  for (const auth of open.splice(0)) auth.close();
});

function setup(respond: (url: string, body: Record<string, unknown>) => Response) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-kiro-signin-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const urls: string[] = [];
  const sleeps: number[] = [];
  let now = NOW;
  const fetcher: typeof fetch = async (input, init) => {
    urls.push(input instanceof Request ? input.url : input.toString());
    return respond(
      input instanceof Request ? input.url : input.toString(),
      JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
    );
  };
  const auth = new ProviderAuth(
    new CredentialStore(join(root, "state"), join(root, "workspace")),
    fetcher,
    () => now,
    undefined,
    async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  );
  open.push(auth);
  return { auth, urls, sleeps };
}
const binding = (optionsJson?: string): CredentialBinding => ({
  provider: "kiro",
  accountId: "kiro-main",
  model: "m",
  kind: "oauth",
  ...(optionsJson === undefined ? {} : { optionsJson }),
});

const social = (url: string) =>
  url.endsWith("/authorization")
    ? json({
        deviceCode: "sd",
        userCode: "SOC-1",
        verificationUriComplete: "https://app.kiro.dev/device?user_code=SOC-1",
        intervalInMilliseconds: 2000,
        expiresInMilliseconds: 300000,
      })
    : undefined;

describe("Kiro sign-in", () => {
  it("returns a challenge for Builder ID, Google and GitHub", async () => {
    const { auth } = setup((url) =>
      url.endsWith("/client/register")
        ? json({ clientId: "cid", clientSecret: "cs" })
        : (social(url) ??
          json({
            deviceCode: "d",
            userCode: "ABCD-EFGH",
            verificationUriComplete: "https://device.sso.us-east-1.amazonaws.com/?c=1",
            interval: 5,
            expiresIn: 600,
          })),
    );
    expect(await auth.begin("o", "kiro", binding(), "builder")).toMatchObject({
      url: "https://device.sso.us-east-1.amazonaws.com/?c=1",
      userCode: "ABCD-EFGH",
    });
    for (const method of ["google", "github"] as const)
      expect(await auth.begin("o", "kiro", binding(), method)).toMatchObject({
        url: "https://app.kiro.dev/device?user_code=SOC-1",
        userCode: "SOC-1",
      });
  });

  it("asks for startUrl and idcRegion before an Identity Center sign-in", async () => {
    const { auth, urls } = setup(() => json({}));
    await expect(auth.begin("o", "kiro", binding(), "idc")).rejects.toThrow(
      /startUrl and idcRegion/,
    );
    await expect(
      auth.begin("o", "kiro", binding('{"startUrl":"https://x.awsapps.com/start"}'), "idc"),
    ).rejects.toThrow(/idcRegion/);
    expect(urls).toEqual([]);
  });

  it("waits through a pending poll, stores a decodable credential, then rotates it on refresh", async () => {
    let polls = 0;
    const refreshBodies: unknown[] = [];
    const { auth, sleeps } = setup((url, body) => {
      const start = social(url);
      if (start) return start;
      if (url.endsWith("/oauth/device/poll"))
        return ++polls === 1
          ? json({ status: "authorization_pending" })
          : json({ accessToken: "acc1", refreshToken: "ref1", expiresIn: 3600, profileArn: ARN });
      if (url.endsWith("/refreshToken")) {
        refreshBodies.push(body);
        return json({ accessToken: "acc2", refreshToken: "ref2", expiresIn: 3600 });
      }
      return json({}, 404);
    });
    const { loginId } = await auth.begin("o", "kiro", binding(), "github");
    const record = await auth.finish("o", loginId, "");
    expect(polls).toBe(2);
    expect(sleeps).toEqual([2000, 2000]);
    if (record.secret.type !== "oauth") throw new Error("expected oauth");
    expect(record.secret.refreshToken).toBe("");
    const stored = decodeKiroLogin(record.secret.accessToken);
    expect(stored).toMatchObject({ method: "github", accessToken: "acc1", refreshToken: "ref1" });
    expect(record.secret.expiresAt).toBe(stored.expiresAt);

    const renewed = await auth.credential(record.id, record.secret.accessToken);
    expect(refreshBodies).toEqual([{ refreshToken: "ref1" }]);
    if (renewed.secret.type !== "oauth") throw new Error("expected oauth");
    expect(decodeKiroLogin(renewed.secret.accessToken)).toMatchObject({
      accessToken: "acc2",
      refreshToken: "ref2",
      accountId: stored.accountId,
    });
  });

  it("asks the person to sign in again when the refresh token is rejected", async () => {
    const { auth } = setup((url) => {
      const start = social(url);
      if (start) return start;
      if (url.endsWith("/oauth/device/poll"))
        return json({
          accessToken: "acc1",
          refreshToken: "ref1",
          expiresIn: 3600,
          profileArn: ARN,
        });
      return json({ error: "invalid_grant" }, 400);
    });
    const { loginId } = await auth.begin("o", "kiro", binding(), "google");
    const record = await auth.finish("o", loginId, "");
    if (record.secret.type !== "oauth") throw new Error("expected oauth");
    const failure = await auth.credential(record.id, record.secret.accessToken).catch((e) => e);
    expect(failure).toMatchObject({ name: "LoginFailure" });
    expect(failure.message).toMatch(/sign in again/);
    expect(failure.message).not.toContain("ref1");
  });
});

const request = (method: string) => ({
  action: "begin",
  account: { provider: "kiro", accountId: "a", model: "m", optionsJson: "{}", method },
});
describe("provider auth request methods", () => {
  it("accepts the Kiro methods and rejects unknown ones", () => {
    for (const method of ["builder", "google", "github", "idc", "device", "long-lived"])
      expect(parseProviderAuthRequest(request(method))).toMatchObject({ action: "begin" });
    expect(() => parseProviderAuthRequest(request("saml"))).toThrow("Invalid account metadata");
  });
});
