import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signAwsRequest } from "../../../../../packages/runtime/src/providers/amazon-bedrock/sigv4.ts";
import {
  CloudCredentials,
  ENTRA_SCOPE,
  GOOGLE_TOKEN_URL,
  assertCloudBinding,
  authenticateCloudRequest,
  parseCloudCredential,
  splitCloudOptions,
} from "../../../../../packages/runtime/src/providers/_shared/cloud-auth.ts";
import type {
  CredentialBinding,
  CredentialSecret,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";

const SECRET_KEY = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

describe("AWS Signature Version 4", () => {
  it("matches the published get-vanilla test vector", () => {
    const headers = new Headers();
    const authorization = signAwsRequest({
      method: "GET",
      url: new URL("https://example.amazonaws.com/"),
      headers,
      body: "",
      region: "us-east-1",
      service: "service",
      keys: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: SECRET_KEY },
      now: new Date("2015-08-30T12:36:00Z"),
      contentSha256Header: false,
    });
    expect(authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, " +
        "SignedHeaders=host;x-amz-date, " +
        "Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("double-encodes the Bedrock model path and signs the session token", () => {
    // Expected signature computed independently (python hmac/hashlib) from the SigV4 rules.
    const headers = new Headers({
      accept: "application/vnd.amazon.eventstream",
      "content-type": "application/json",
    });
    const authorization = signAwsRequest({
      method: "POST",
      url: new URL(
        "https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-6%3A0/converse-stream",
      ),
      headers,
      body: '{"messages":[]}',
      region: "us-east-1",
      service: "bedrock",
      keys: {
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: SECRET_KEY,
        sessionToken: "SESSIONTOKEN",
      },
      now: new Date("2024-01-02T03:04:05Z"),
    });
    expect(authorization).toContain(
      "SignedHeaders=accept;content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token",
    );
    expect(authorization).toContain(
      "Signature=dd818bbdd9f21679a223e58b3cd8f73c68a28cc8fd5284cb94e94ddb56a87bf0",
    );
    expect(headers.get("x-amz-security-token")).toBe("SESSIONTOKEN");
    expect(headers.get("authorization")).toBe(authorization);
  });
});

function host(overrides: ConstructorParameters<typeof CloudCredentials>[0] = {}) {
  return new CloudCredentials({ env: {}, home: "/home/none", ...overrides });
}
// The product joins home paths with this platform's separator.
const files = (map: Record<string, string>) => (path: string) => map[path.replaceAll("\\", "/")];

const external = (source: "environment" | "shared-config", profile?: string): CredentialSecret => ({
  type: "external",
  cloud: "aws",
  source,
  ...(profile ? { profile } : {}),
});

describe("AWS credential sources", () => {
  it("reads key id, secret and session token from the environment", () => {
    const cloud = host({
      env: {
        AWS_ACCESS_KEY_ID: "AKIAENVEXAMPLE0001",
        AWS_SECRET_ACCESS_KEY: "env-secret-access-key",
        AWS_SESSION_TOKEN: "env-session-token",
      },
    });
    expect(cloud.awsKeys(external("environment"))).toEqual({
      type: "aws",
      accessKeyId: "AKIAENVEXAMPLE0001",
      secretAccessKey: "env-secret-access-key",
      sessionToken: "env-session-token",
    });
  });
  it("reads a named profile from the shared credentials file, with config as lower precedence", () => {
    const cloud = host({
      env: { AWS_PROFILE: "work" },
      readFile: files({
        "/home/none/.aws/credentials":
          "[default]\naws_access_key_id = AKIADEFAULT000001\naws_secret_access_key = default-secret\n" +
          "[work]\naws_access_key_id = AKIAWORK00000001\naws_secret_access_key = work-secret\n# comment\n",
        "/home/none/.aws/config":
          "[profile work]\nregion = eu-west-1\naws_session_token = config-token\n",
      }),
    });
    expect(cloud.awsKeys(external("shared-config"))).toMatchObject({
      accessKeyId: "AKIAWORK00000001",
      secretAccessKey: "work-secret",
      sessionToken: "config-token",
    });
    expect(cloud.awsKeys(external("shared-config", "default"))).toMatchObject({
      accessKeyId: "AKIADEFAULT000001",
    });
  });
  it("refuses incomplete sources without echoing values", () => {
    const cloud = host({ env: { AWS_ACCESS_KEY_ID: "AKIAONLYID0000001" } });
    expect(() => cloud.awsKeys(external("environment"))).toThrow(
      "AWS credentials unavailable from environment (details withheld)",
    );
    expect(() => cloud.awsKeys(external("shared-config"))).toThrow("unavailable");
  });
});

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" });

const bindingFor = (kind: string): CredentialBinding => ({
  provider: kind,
  accountId: "a",
  model: "m",
  kind,
});

describe("cloud credential input", () => {
  it("treats ordinary API keys and other adapter kinds as not cloud JSON", () => {
    expect(parseCloudCredential("bedrock-converse", "plain-bearer-key")).toBeUndefined();
    expect(parseCloudCredential("responses", '{"accessKeyId":"x"}')).toBeUndefined();
  });
  it("parses each cloud's stored and external forms", () => {
    expect(
      parseCloudCredential(
        "bedrock-converse",
        JSON.stringify({
          accessKeyId: "AKIDEXAMPLE0000001",
          secretAccessKey: SECRET_KEY,
          sessionToken: "tok",
        }),
      ),
    ).toEqual({
      type: "aws",
      accessKeyId: "AKIDEXAMPLE0000001",
      secretAccessKey: SECRET_KEY,
      sessionToken: "tok",
    });
    expect(
      parseCloudCredential("bedrock-converse", '{"source":"shared-config","profile":"work"}'),
    ).toEqual({ type: "external", cloud: "aws", source: "shared-config", profile: "work" });
    expect(
      parseCloudCredential(
        "azure-responses",
        '{"tenantId":"contoso.onmicrosoft.com","clientId":"11111111-2222-3333-4444-555555555555","clientSecret":"s3cret"}',
      ),
    ).toMatchObject({ type: "entra-client", clientSecret: "s3cret" });
    expect(parseCloudCredential("azure-responses", '{"source":"environment"}')).toEqual({
      type: "external",
      cloud: "entra",
      source: "environment",
    });
    const vertex = parseCloudCredential(
      "generate-content",
      JSON.stringify({
        type: "service_account",
        client_email: "sa@p.iam.gserviceaccount.com",
        private_key: pem,
        project_id: "p",
      }),
    );
    expect(vertex).toMatchObject({
      type: "vertex-service-account",
      clientEmail: "sa@p.iam.gserviceaccount.com",
    });
  });
  it("rejects malformed or unsupported cloud JSON without echoing it", () => {
    for (const [kind, text] of [
      ["bedrock-converse", '{"accessKeyId":"short","secretAccessKey":"leaked-secret-value"}'],
      ["bedrock-converse", '{"source":"environment","extra":"leaked-secret-value"}'],
      ["azure-responses", '{"source":"shared-config"}'],
      ["generate-content", '{"type":"external_account","leaked":"leaked-secret-value"}'],
    ] as const) {
      let message = "";
      try {
        parseCloudCredential(kind, text);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe("Invalid cloud credential (details withheld)");
    }
  });
  it("binds each credential to its own adapter and Vertex to routing", () => {
    const aws: CredentialSecret = { type: "external", cloud: "aws", source: "environment" };
    const routing = splitCloudOptions(
      '{"vertex":{"project":"my-project-1","location":"us-central1"}}',
    ).vertex;
    expect(() => assertCloudBinding(bindingFor("generate-content"), aws, undefined)).toThrow(
      "aws credentials require the bedrock-converse provider",
    );
    expect(() => assertCloudBinding(bindingFor("bedrock-converse"), aws, undefined)).not.toThrow();
    const vertex: CredentialSecret = { type: "external", cloud: "vertex", source: "environment" };
    expect(() => assertCloudBinding(bindingFor("generate-content"), vertex, undefined)).toThrow(
      "routing",
    );
    expect(() => assertCloudBinding(bindingFor("generate-content"), vertex, routing)).not.toThrow();
    expect(() =>
      assertCloudBinding(bindingFor("generate-content"), { type: "api-key", apiKey: "k" }, routing),
    ).toThrow("requires a Vertex credential");
    expect(() => splitCloudOptions('{"vertex":{"project":"p","location":"us-central1"}}')).toThrow(
      "valid project and location",
    );
    expect(() =>
      splitCloudOptions('{"vertex":{"project":"my-project-1","location":"https://evil/"}}'),
    ).toThrow("valid project and location");
  });
});

interface Exchange {
  url: string;
  form: URLSearchParams;
}
function tokenServer(lifetimeSeconds = 3600) {
  const exchanges: Exchange[] = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    exchanges.push({
      url: url instanceof Request ? url.url : String(url),
      form: new URLSearchParams(init?.body as string),
    });
    return new Response(
      JSON.stringify({ access_token: `token-${exchanges.length}`, expires_in: lifetimeSeconds }),
    );
  };
  return { exchanges, fetcher };
}

describe("cloud bearer tokens", () => {
  const entra: CredentialSecret = {
    type: "entra-client",
    tenantId: "contoso.onmicrosoft.com",
    clientId: "11111111-2222-3333-4444-555555555555",
    clientSecret: "client-secret-value",
  };
  it("exchanges Entra client credentials for the Cognitive Services scope, single-flight and cached", async () => {
    const server = tokenServer();
    let now = 1_000_000;
    const cloud = host({ fetcher: server.fetcher, clock: () => now });
    const [a, b] = await Promise.all([cloud.bearer(entra), cloud.bearer(entra)]);
    expect([a, b]).toEqual(["token-1", "token-1"]);
    expect(server.exchanges).toHaveLength(1);
    expect(server.exchanges[0]?.url).toBe(
      "https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token",
    );
    expect(Object.fromEntries(server.exchanges[0]?.form ?? [])).toEqual({
      grant_type: "client_credentials",
      client_id: "11111111-2222-3333-4444-555555555555",
      client_secret: "client-secret-value",
      scope: ENTRA_SCOPE,
    });
    now += 3600_000 - 61_000;
    expect(await cloud.bearer(entra)).toBe("token-1");
    now += 2_000; // inside the 60 s early-expiry window
    expect(await cloud.bearer(entra)).toBe("token-2");
    cloud.invalidate(entra);
    expect(await cloud.bearer(entra)).toBe("token-3");
  });
  it("reads Entra from the environment and withholds exchange failures", async () => {
    const server = tokenServer();
    const cloud = host({
      fetcher: server.fetcher,
      env: {
        AZURE_TENANT_ID: "tenant-1",
        AZURE_CLIENT_ID: "client-1",
        AZURE_CLIENT_SECRET: "env-secret",
      },
    });
    await cloud.bearer({ type: "external", cloud: "entra", source: "environment" });
    expect(server.exchanges[0]?.form.get("client_secret")).toBe("env-secret");
    const failing = host({
      env: {
        AZURE_TENANT_ID: "tenant-1",
        AZURE_CLIENT_ID: "client-1",
        AZURE_CLIENT_SECRET: "env-secret",
      },
      fetcher: async () => new Response("denied env-secret", { status: 401 }),
    });
    await expect(
      failing.bearer({ type: "external", cloud: "entra", source: "environment" }),
    ).rejects.toThrow("Cloud token exchange failed (details withheld)");
  });
  it("signs a Google service-account assertion that the public key verifies", async () => {
    const server = tokenServer();
    const secret = parseCloudCredential(
      "generate-content",
      JSON.stringify({
        type: "service_account",
        client_email: "sa@p.iam.gserviceaccount.com",
        private_key: pem,
      }),
    ) as CredentialSecret;
    const cloud = host({ fetcher: server.fetcher, clock: () => 1_700_000_000_000 });
    await cloud.bearer(secret);
    const exchange = server.exchanges[0];
    expect(exchange?.url).toBe(GOOGLE_TOKEN_URL);
    expect(exchange?.form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, claims, signature] = (exchange?.form.get("assertion") ?? "").split(".");
    expect(JSON.parse(Buffer.from(header ?? "", "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString())).toEqual({
      iss: "sa@p.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: GOOGLE_TOKEN_URL,
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
    const verifier = createVerify("RSA-SHA256").update(`${header}.${claims}`);
    expect(verifier.verify(pair.publicKey, Buffer.from(signature ?? "", "base64url"))).toBe(true);
  });
  it("uses the gcloud authorized-user file for the shared-config source and GOOGLE_APPLICATION_CREDENTIALS for env", async () => {
    const server = tokenServer();
    const user = JSON.stringify({
      type: "authorized_user",
      client_id: "cid",
      client_secret: "csecret",
      refresh_token: "rtoken",
    });
    const cloud = host({
      fetcher: server.fetcher,
      readFile: files({
        "/home/none/.config/gcloud/application_default_credentials.json": user,
        "/etc/sa.json": user,
      }),
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/etc/sa.json" },
    });
    await cloud.bearer({ type: "external", cloud: "vertex", source: "shared-config" });
    expect(Object.fromEntries(server.exchanges[0]?.form ?? [])).toEqual({
      grant_type: "refresh_token",
      client_id: "cid",
      client_secret: "csecret",
      refresh_token: "rtoken",
    });
    await cloud.bearer({ type: "external", cloud: "vertex", source: "environment" });
    await expect(
      host().bearer({ type: "external", cloud: "vertex", source: "environment" }),
    ).rejects.toThrow("Google credentials unavailable from environment (details withheld)");
  });
});

describe("cloud request authentication", () => {
  const bedrock: CredentialBinding = {
    provider: "bedrock-converse",
    accountId: "a",
    model: "m",
    kind: "bedrock-converse",
    optionsJson: '{"bedrock-converse":{"region":"us-east-1","maxOutputTokens":1024}}',
  };
  const aws: CredentialSecret = {
    type: "aws",
    accessKeyId: "AKIDEXAMPLE0000001",
    secretAccessKey: SECRET_KEY,
  };
  const now = new Date("2024-01-02T03:04:05Z");
  it("signs Bedrock only for the account region and never forwards the adapter placeholder", async () => {
    const headers = new Headers({ authorization: "Bearer placeholder-marker" });
    const result = await authenticateCloudRequest(
      host(),
      aws,
      bedrock,
      {
        url: "https://bedrock-runtime.us-east-1.amazonaws.com/model/m/converse-stream",
        method: "POST",
        headers,
        body: "{}",
      },
      now,
    );
    expect(headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE0000001\/20240102\/us-east-1\/bedrock\/aws4_request/u,
    );
    expect(headers.get("authorization")).not.toContain("placeholder-marker");
    expect(result.secrets).toEqual([SECRET_KEY]);
    for (const url of [
      "https://bedrock-runtime.eu-west-1.amazonaws.com/model/m/converse-stream",
      "https://bedrock-runtime.us-east-1.amazonaws.com.evil.example/model/m/converse-stream",
      "http://bedrock-runtime.us-east-1.amazonaws.com/model/m/converse-stream",
    ])
      await expect(
        authenticateCloudRequest(
          host(),
          aws,
          bedrock,
          { url, method: "POST", headers: new Headers(), body: "{}" },
          now,
        ),
      ).rejects.toThrow(/must use https|does not match/u);
  });
  it("routes Gemini requests to the account's Vertex project and location with a bearer token", async () => {
    const server = tokenServer();
    const binding: CredentialBinding = {
      provider: "generate-content",
      accountId: "a",
      model: "gemini-2.5-pro",
      kind: "generate-content",
      optionsJson:
        '{"generate-content":{"maxOutputTokens":1024},"vertex":{"project":"my-project-1","location":"europe-west4"}}',
    };
    const secret: CredentialSecret = { type: "external", cloud: "vertex", source: "environment" };
    const cloud = host({
      fetcher: server.fetcher,
      readFile: files({
        "/k.json": JSON.stringify({
          type: "authorized_user",
          client_id: "c",
          client_secret: "s",
          refresh_token: "r",
        }),
      }),
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/k.json" },
    });
    const headers = new Headers({ "x-goog-api-key": "placeholder-marker" });
    const result = await authenticateCloudRequest(
      cloud,
      secret,
      binding,
      {
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
        method: "POST",
        headers,
        body: "{}",
      },
      now,
    );
    expect(result.url).toBe(
      "https://europe-west4-aiplatform.googleapis.com/v1/projects/my-project-1/locations/europe-west4/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
    );
    expect(headers.get("authorization")).toBe("Bearer token-1");
    expect(headers.has("x-goog-api-key")).toBe(false);
    await expect(
      authenticateCloudRequest(
        cloud,
        secret,
        binding,
        {
          url: "https://generativelanguage.googleapis.com/v1beta/models",
          method: "GET",
          headers: new Headers(),
          body: undefined,
        },
        now,
      ),
    ).rejects.toThrow("does not match the account routing");
  });
  it("sends the Entra bearer only to the account's Azure resource host", async () => {
    const server = tokenServer();
    const binding: CredentialBinding = {
      provider: "azure-responses",
      accountId: "a",
      model: "gpt",
      kind: "azure-responses",
      optionsJson: '{"azure-responses":{"resourceHost":"mine.openai.azure.com"}}',
    };
    const secret: CredentialSecret = {
      type: "entra-client",
      tenantId: "t",
      clientId: "c",
      clientSecret: "client-secret-value",
    };
    const cloud = host({ fetcher: server.fetcher });
    const headers = new Headers({ "api-key": "placeholder-marker" });
    await authenticateCloudRequest(
      cloud,
      secret,
      binding,
      {
        url: "https://mine.openai.azure.com/openai/v1/responses",
        method: "POST",
        headers,
        body: "{}",
      },
      now,
    );
    expect(headers.get("authorization")).toBe("Bearer token-1");
    expect(headers.has("api-key")).toBe(false);
    await expect(
      authenticateCloudRequest(
        cloud,
        secret,
        binding,
        {
          url: "https://other.openai.azure.com/openai/v1/responses",
          method: "POST",
          headers: new Headers(),
          body: "{}",
        },
        now,
      ),
    ).rejects.toThrow("does not match the account resource");
  });
});
