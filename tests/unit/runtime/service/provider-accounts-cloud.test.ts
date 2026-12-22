import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { requestBedrockConverse } from "../../../../packages/runtime/src/providers/amazon-bedrock/converse.ts";
import { CloudCredentials } from "../../../../packages/runtime/src/providers/_shared/cloud-auth.ts";
import { requestGenerateContent } from "../../../../packages/runtime/src/providers/_dialects/generate-content.ts";
import { requestResponses } from "../../../../packages/runtime/src/providers/_dialects/responses.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Seen {
  url: string;
  headers: Headers;
}

function setup(
  respond: (seen: Seen, index: number) => Response,
  env: NodeJS.ProcessEnv = {},
  readFile: (path: string) => string | undefined = () => undefined,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cloud-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const seen: Seen[] = [];
  const exchanges: string[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("login.microsoftonline.com") || url.includes("oauth2.googleapis.com")) {
      exchanges.push(url);
      return new Response(
        JSON.stringify({ access_token: `cloud-token-${exchanges.length}`, expires_in: 3600 }),
      );
    }
    const entry = { url, headers: new Headers(init?.headers) };
    seen.push(entry);
    return respond(entry, seen.length - 1);
  };
  const cloud = new CloudCredentials({ fetcher, env, readFile, home: "/home/none" });
  return { accounts: new ProviderAccounts(state, workspace, fetcher, cloud), seen, exchanges };
}

const unavailable = () => new Response("", { status: 503 });
const BEDROCK = {
  provider: "bedrock-converse",
  accountId: "aws-main",
  model: "us.anthropic.claude-sonnet-4-6:0",
  optionsJson: '{"bedrock-converse":{"region":"us-east-1","maxOutputTokens":512}}',
};
const GEMINI = {
  provider: "generate-content",
  accountId: "gcp-main",
  model: "gemini-2.5-pro",
  optionsJson:
    '{"generate-content":{"maxOutputTokens":512},"vertex":{"project":"my-project-1","location":"us-central1"}}',
};
const AZURE = {
  provider: "azure-responses",
  accountId: "azure-main",
  model: "gpt-5",
  optionsJson: '{"azure-responses":{"resourceHost":"mine.openai.azure.com"}}',
};
const SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

describe("cloud credentials through the provider transport", () => {
  it("signs Bedrock Converse with SigV4 from stored keys and never sends a bearer", async () => {
    const box = setup(unavailable);
    box.accounts.saveCredential(
      BEDROCK,
      JSON.stringify({
        accessKeyId: "AKIDEXAMPLE0000001",
        secretAccessKey: SECRET,
        sessionToken: "session-tok",
      }),
    );
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "bedrock-converse") throw new Error("expected a Bedrock provider");
    const result = await requestBedrockConverse(
      {
        selection: provider.selection,
        body: { messages: [{ role: "user", content: [{ text: "hi" }] }] },
      },
      provider.fetcher,
    );
    expect(result.status).not.toBe("completed");
    const [request] = box.seen;
    expect(request?.url).toBe(
      "https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-6%3A0/converse-stream",
    );
    const authorization = request?.headers.get("authorization") ?? "";
    expect(authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE0000001\/\d{8}\/us-east-1\/bedrock\/aws4_request, SignedHeaders=.*x-amz-security-token.*, Signature=[0-9a-f]{64}$/u,
    );
    expect(request?.headers.get("x-amz-security-token")).toBe("session-tok");
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain("session-tok");
  });

  it("resolves AWS keys from the environment at send time and persists none of them", async () => {
    const box = setup(unavailable, {
      AWS_ACCESS_KEY_ID: "AKIAENVEXAMPLE0001",
      AWS_SECRET_ACCESS_KEY: SECRET,
    });
    const record = box.accounts.saveCredential(BEDROCK, '{"source":"environment"}');
    expect(record.secret).toEqual({ type: "external", cloud: "aws", source: "environment" });
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "bedrock-converse") throw new Error("expected a Bedrock provider");
    await requestBedrockConverse(
      {
        selection: provider.selection,
        body: { messages: [{ role: "user", content: [{ text: "hi" }] }] },
      },
      provider.fetcher,
    );
    expect(box.seen[0]?.headers.get("authorization")).toContain("Credential=AKIAENVEXAMPLE0001/");
  });

  it("routes Vertex through project/location, and re-exchanges once after a 401", async () => {
    const box = setup(
      (_seen, index) => (index === 0 ? new Response("", { status: 401 }) : unavailable()),
      { GOOGLE_APPLICATION_CREDENTIALS: "/adc.json" },
      (path) =>
        path === "/adc.json"
          ? JSON.stringify({
              type: "authorized_user",
              client_id: "c",
              client_secret: "s",
              refresh_token: "r",
            })
          : undefined,
    );
    box.accounts.saveCredential(GEMINI, '{"source":"environment"}');
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "generate-content") throw new Error("expected a Gemini provider");
    await requestGenerateContent(
      {
        selection: provider.selection,
        body: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
      },
      provider.fetcher,
    );
    expect(box.seen.map((entry) => entry.url)).toEqual(
      Array(2).fill(
        "https://us-central1-aiplatform.googleapis.com/v1/projects/my-project-1/locations/us-central1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
      ),
    );
    expect(box.seen.map((entry) => entry.headers.get("authorization"))).toEqual([
      "Bearer cloud-token-1",
      "Bearer cloud-token-2",
    ]);
    expect(box.seen.length).toBeGreaterThan(0);
    expect(box.seen.every((entry) => !entry.headers.has("x-goog-api-key"))).toBe(true);
  });

  it("authenticates Azure Responses with an Entra bearer instead of an api-key header", async () => {
    const box = setup(unavailable);
    box.accounts.saveCredential(
      AZURE,
      '{"tenantId":"contoso.onmicrosoft.com","clientId":"11111111-2222-3333-4444-555555555555","clientSecret":"client-secret-value"}',
    );
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "azure-responses") throw new Error("expected an Azure provider");
    await requestResponses(
      {
        selection: provider.selection,
        body: { input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }] },
      },
      provider.fetcher,
    );
    expect(box.seen[0]?.url).toBe("https://mine.openai.azure.com/openai/v1/responses");
    expect(box.seen[0]?.headers.get("authorization")).toBe("Bearer cloud-token-1");
    expect(box.seen[0]?.headers.has("api-key")).toBe(false);
    expect(box.exchanges).toEqual([
      "https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token",
    ]);
  });

  it("refuses mismatched credential/adapter pairs and Vertex routing without a Vertex credential", () => {
    const box = setup(unavailable);
    expect(() => box.accounts.saveCredential(AZURE, '{"source":"shared-config"}')).toThrow(
      "Invalid cloud credential",
    );
    expect(() =>
      box.accounts.saveCredential(
        { ...GEMINI, optionsJson: '{"generate-content":{"maxOutputTokens":512}}' },
        '{"source":"environment"}',
      ),
    ).toThrow("routing");
    expect(() => box.accounts.saveCredential(GEMINI, "plain-gemini-api-key")).toThrow(
      "requires a Vertex credential",
    );
    expect(box.accounts.auth.store.records()).toEqual([]);
  });
});
