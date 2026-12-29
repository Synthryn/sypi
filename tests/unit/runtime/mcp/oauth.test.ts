import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpCredentials } from "../../../../packages/runtime/src/mcp/credentials.ts";
import { McpOAuth } from "../../../../packages/runtime/src/mcp/oauth.ts";
import { startFakeOAuth, type FakeOAuthOptions } from "./oauth-fixture.ts";
import {
  parseMcpServerSetting,
  type McpServerSetting,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";

type Remote = McpServerSetting & {
  readonly transport: Extract<McpServerSetting["transport"], { readonly kind: "remote" }>;
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function setup(options: FakeOAuthOptions = {}, oauth?: Record<string, unknown>) {
  const fake = await startFakeOAuth(options);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-oauth-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const credentials = new McpCredentials(join(root, "state"), workspace);
  let time = 1_000_000;
  const service = new McpOAuth({ credentials, now: () => time });
  cleanups.push(async () => {
    service.close();
    await fake.close();
    rmSync(root, { recursive: true, force: true });
  });
  const server = parseMcpServerSetting({
    id: "docs",
    name: "Docs",
    enabled: true,
    transport: { kind: "remote", url: fake.mcpUrl, ...(oauth ? { oauth } : {}) },
  }) as Remote;
  return {
    fake,
    credentials,
    service,
    server,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
type Harness = Awaited<ReturnType<typeof setup>>;

/** What a browser does: open the authorization address, then follow the redirect it gets back. */
async function approve(url: string): Promise<string> {
  const reply = await fetch(url, { redirect: "manual" });
  const location = reply.headers.get("location");
  if (location === null) throw new Error("the authorization server did not redirect");
  return location;
}

async function signedIn(h: Harness): Promise<void> {
  const challenge = await h.service.begin("p", h.server, new AbortController().signal);
  const callback = await approve(challenge.url);
  await h.service.complete("p", h.server, callback);
}

const bearer = (h: Harness): string | undefined =>
  h.credentials.read("p", h.server)?.authentication.headers["authorization"];

const until = (check: () => boolean) => eventually(() => expect(check()).toBe(true));

describe("MCP OAuth", () => {
  it.each([true, false])(
    "uses the configured client metadata document only where the server takes one: %s",
    async (metadataDocuments) => {
      const address = "https://example.com/sypi/client.json";
      const h = await setup({ metadataDocuments }, { clientMetadataUrl: address });
      const challenge = await h.service.begin("p", h.server, new AbortController().signal);
      expect(new URL(challenge.url).searchParams.get("client_id")).toBe(
        metadataDocuments ? address : "client-1",
      );
      expect(h.fake.registrations).toHaveLength(metadataDocuments ? 0 : 1);
    },
  );

  it("discovers from the 401 challenge, registers, and finishes through the loopback redirect", async () => {
    const h = await setup();
    const challenge = await h.service.begin("p", h.server, new AbortController().signal);
    const url = new URL(challenge.url);
    expect(challenge.authorizationOrigin).toBe(h.fake.origin);
    expect(challenge.callbackListening).toBe(true);
    expect(challenge.scope).toBe("read write");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe(h.fake.mcpUrl);
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(h.fake.registrations[0]).toMatchObject({
      redirect_uris: [url.searchParams.get("redirect_uri")],
      token_endpoint_auth_method: "none",
    });
    expect(h.service.status("p", h.server)).toMatchObject({
      state: "none",
      pending: { phase: "waiting" },
    });
    // The browser hits the loopback listener the runtime opened.
    expect((await fetch(await approve(challenge.url))).status).toBe(200);
    await until(() => h.service.status("p", h.server).state === "signed-in");
    expect(h.service.status("p", h.server)).toEqual({
      state: "signed-in",
      account: "ada@example.com",
      issuer: `${h.fake.origin}/as`,
      scope: "read write",
      expiresAt: 1_000_000 + 3_600_000,
    });
    const exchange = h.fake.tokenRequests[0];
    expect(exchange?.get("grant_type")).toBe("authorization_code");
    expect(exchange?.get("resource")).toBe(h.fake.mcpUrl);
    const header = bearer(h);
    const accepted = await fetch(h.fake.mcpUrl, {
      method: "POST",
      headers: { authorization: header ?? "" },
      body: "{}",
    });
    expect(accepted.status).toBe(200);
  });

  it("answers 400 to a request whose address does not parse, and keeps listening", async () => {
    const h = await setup();
    const challenge = await h.service.begin("p", h.server, new AbortController().signal);
    const redirect = new URL(new URL(challenge.url).searchParams.get("redirect_uri") ?? "");
    const status = await new Promise((resolve, reject) => {
      request({ host: redirect.hostname, port: redirect.port, path: "//[" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
        .on("error", reject)
        .end();
    });
    expect(status).toBe(400);
    await h.service.complete("p", h.server, await approve(challenge.url));
  });

  it("refuses a response that names another authorization server", async () => {
    const h = await setup();
    const challenge = await h.service.begin("p", h.server, new AbortController().signal);
    const forged = new URL(await approve(challenge.url));
    forged.searchParams.set("iss", "https://other.example");
    await expect(h.service.complete("p", h.server, forged.href)).rejects.toThrow("another server");
    expect(bearer(h)).toBeUndefined();
  });

  it("finishes from a pasted redirect address or code, and refuses a foreign state", async () => {
    const h = await setup();
    const challenge = await h.service.begin("p", h.server, new AbortController().signal);
    const callback = new URL(await approve(challenge.url));
    const forged = new URL(callback.href);
    forged.searchParams.set("state", "someone-else");
    await expect(h.service.complete("p", h.server, forged.href)).rejects.toThrow(
      "not this sign-in",
    );
    expect(h.service.status("p", h.server).state).toBe("none");
    await h.service.complete("p", h.server, callback.href);
    expect(h.service.status("p", h.server).state).toBe("signed-in");
    expect(h.service.status("p", h.server).pending).toBeUndefined();
    // A second attempt starts over: the code was single use.
    await expect(h.service.complete("p", h.server, callback.href)).rejects.toThrow("expired");
    const again = await h.service.begin("p", h.server, new AbortController().signal);
    const code = new URL(await approve(again.url)).searchParams.get("code") ?? "";
    await h.service.complete("p", h.server, code);
    expect(bearer(h)).toBeDefined();
  });

  it("sends a long PKCE verifier and a fresh challenge for every sign-in", async () => {
    const h = await setup();
    await signedIn(h);
    const verifier = h.fake.tokenRequests[0]?.get("code_verifier") ?? "";
    const challenge = new URL(
      (await h.service.begin("p", h.server, new AbortController().signal)).url,
    ).searchParams.get("code_challenge");
    expect(challenge).not.toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(verifier.length).toBeGreaterThanOrEqual(43);
  });

  it("renews a lapsing token with the refresh token and keeps the rotated one", async () => {
    const h = await setup({ expiresIn: 120 });
    await signedIn(h);
    const first = bearer(h);
    await h.service.ensureFresh("p", h.server, new AbortController().signal);
    expect(bearer(h)).toBe(first);
    expect(h.fake.tokenRequests).toHaveLength(1);
    h.advance(90_000);
    await h.service.ensureFresh("p", h.server, new AbortController().signal);
    expect(bearer(h)).not.toBe(first);
    const refresh = h.fake.tokenRequests[1];
    expect(refresh?.get("grant_type")).toBe("refresh_token");
    expect(refresh?.get("resource")).toBe(h.fake.mcpUrl);
    expect(h.service.status("p", h.server).state).toBe("signed-in");
    h.advance(90_000);
    await h.service.ensureFresh("p", h.server, new AbortController().signal);
    expect(h.fake.tokenRequests).toHaveLength(3);
  });

  it("shows expired when the server refuses the refresh token, until the person signs in again", async () => {
    const h = await setup({ expiresIn: 120 });
    await signedIn(h);
    h.fake.setRefreshing("reject");
    h.advance(200_000);
    await h.service.ensureFresh("p", h.server, new AbortController().signal);
    expect(h.service.status("p", h.server)).toMatchObject({
      state: "expired",
      account: "ada@example.com",
    });
    h.fake.setRefreshing("rotate");
    await signedIn(h);
    expect(h.service.status("p", h.server).state).toBe("signed-in");
  });

  it("signs out by revoking both tokens and forgetting the grant", async () => {
    const h = await setup();
    await signedIn(h);
    const access = bearer(h)?.replace("Bearer ", "");
    await h.service.signOut("p", h.server, new AbortController().signal);
    expect(h.fake.revocations.map((form) => form.get("token_type_hint"))).toEqual([
      "refresh_token",
      "access_token",
    ]);
    expect(h.fake.revocations[1]?.get("token")).toBe(access);
    expect(h.service.status("p", h.server).state).toBe("none");
    expect(h.credentials.read("p", h.server)).toBeUndefined();
  });

  it("uses a configured client id and scopes when the server cannot register clients", async () => {
    const h = await setup({ registration: false }, { clientId: "preset", scopes: ["mail.read"] });
    const challenge = await h.service.begin("p", h.server, new AbortController().signal);
    const url = new URL(challenge.url);
    expect(url.searchParams.get("client_id")).toBe("preset");
    expect(url.searchParams.get("scope")).toBe("mail.read");
    expect(h.fake.registrations).toHaveLength(0);
  });

  it("says what is missing when there is no client registration and no configured id", async () => {
    const h = await setup({ registration: false });
    await expect(h.service.begin("p", h.server, new AbortController().signal)).rejects.toThrow(
      "no dynamic client registration",
    );
    expect(h.service.status("p", h.server).pending).toBeUndefined();
  });

  it("refuses an authorization server that does not offer S256", async () => {
    const h = await setup({ pkce: ["plain"] });
    await expect(h.service.begin("p", h.server, new AbortController().signal)).rejects.toThrow(
      "PKCE",
    );
  });

  it("keeps a pasted token and a sign-in mutually exclusive in the credential store", async () => {
    const h = await setup();
    await signedIn(h);
    h.credentials.set("p", h.server, "pasted-token");
    expect(h.service.status("p", h.server).state).toBe("none");
    expect(bearer(h)).toBe("Bearer pasted-token");
    await signedIn(h);
    expect(h.service.status("p", h.server).state).toBe("signed-in");
  });

  it("scopes the grant to the profile and server it was made for", async () => {
    const h = await setup();
    await signedIn(h);
    expect(h.credentials.readGrant("other", h.server)).toBeUndefined();
    const sibling = parseMcpServerSetting({
      id: "other-server",
      name: "Other",
      enabled: true,
      transport: { kind: "remote", url: h.fake.mcpUrl },
    });
    expect(h.credentials.readGrant("p", sibling)).toBeUndefined();
  });
});
