import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import {
  CredentialStore,
  type CredentialBinding,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";
import {
  museCodeRequest,
  museCodeResponse,
} from "../../../../../packages/runtime/src/providers/muse-code/index.ts";
import { RESPONSES_PROVIDERS } from "../../../../../packages/runtime/src/providers/registry.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ACCOUNT_TOKEN = "account-token-secret-123";
const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;

interface Call {
  url: string;
  headers: Headers;
  body: string;
}

function setup(respond: (call: Call) => Response) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-muse-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const calls: Call[] = [];
  const now = 1_800_000_000_000;
  const fetcher: typeof fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: input instanceof Request ? input.url : input.toString(),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(call);
    return respond(call);
  };
  const auth = new ProviderAuth(
    new CredentialStore(join(root, "state"), join(root, "workspace")),
    fetcher,
    () => now,
    undefined,
    async () => undefined,
  );
  return { auth, calls, now };
}

const binding: CredentialBinding = {
  provider: "muse-code",
  accountId: "muse-code-main",
  model: "m",
  kind: "meta-responses",
};
const device = () =>
  Response.json({
    device_code: "dev-1",
    user_code: "ABCD-EFGH",
    verification_uri: "https://auth.meta.com/device",
    expires_in: 900,
    interval: 5,
  });

describe("muse code sign-in", () => {
  it("starts the device grant with the client id and version header, then mints the key", async () => {
    const key = jwt(1_800_003_600);
    const { auth, calls } = setup((call) => {
      if (call.url.endsWith("/device/authorization/")) return device();
      if (call.url.endsWith("/device/token/"))
        return Response.json({ access_token: ACCOUNT_TOKEN });
      return Response.json({ api_key: key, is_subs_active: true });
    });
    const challenge = await auth.begin("ui", "muse-code", binding);
    expect(challenge.userCode).toBe("ABCD-EFGH");
    expect(calls[0]?.url).toBe("https://auth.meta.com/oidc/device/authorization/");
    expect(calls[0]?.headers.get("x-api-version")).toBe("1.0.0");
    expect(new URLSearchParams(calls[0]?.body).get("client_id")).toBe("1031625952748946");

    const record = await auth.finish("ui", challenge.loginId, "");
    expect(calls[1]?.url).toBe("https://auth.meta.com/oidc/device/token/");
    expect(new URLSearchParams(calls[1]?.body).get("device_code")).toBe("dev-1");
    expect(calls[2]?.url).toBe("https://api.meta.ai/muse-code/key");
    expect(calls[2]?.headers.get("authorization")).toBe(`Bearer ${ACCOUNT_TOKEN}`);
    expect(calls[2]?.headers.get("x-api-version")).toBe("1.0.0");
    expect(JSON.parse(calls[2]?.body ?? "")).toEqual({ onboard: true });
    // Requests use the minted key; the account token is not kept.
    expect(record.secret).toMatchObject({ type: "oauth", accessToken: key });
    expect(JSON.stringify(record.secret)).not.toContain(ACCOUNT_TOKEN);
  });

  it("treats an opaque key as never expiring", async () => {
    const { auth } = setup((call) => {
      if (call.url.endsWith("/device/authorization/")) return device();
      if (call.url.endsWith("/device/token/"))
        return Response.json({ access_token: ACCOUNT_TOKEN });
      return Response.json({ api_key: "opaque-key" });
    });
    const challenge = await auth.begin("ui", "muse-code", binding);
    const record = await auth.finish("ui", challenge.loginId, "");
    const secret = record.secret;
    if (secret.type !== "oauth") throw new Error("expected oauth");
    expect(secret.accessToken).toBe("opaque-key");
    expect(secret.expiresAt).toBeGreaterThan(1_800_000_000_000 + 5 * 365 * 86_400_000);
  });

  it.each([
    [
      "inactive subscription",
      { is_subs_active: false, api_key: "k" },
      200,
      "an active subscription",
    ],
    ["payment needed", { require_payment: true }, 200, "an active subscription"],
    ["no key", {}, 200, "unexpected response"],
    ["host error echoing the token", { error: ACCOUNT_TOKEN }, 500, "refused the request"],
  ])("fails %s without leaking tokens", async (_name, answer, status, why) => {
    const { auth } = setup((call) => {
      if (call.url.endsWith("/device/authorization/")) return device();
      if (call.url.endsWith("/device/token/"))
        return Response.json({ access_token: ACCOUNT_TOKEN });
      return Response.json(answer, { status });
    });
    const challenge = await auth.begin("ui", "muse-code", binding);
    const failure = await auth.finish("ui", challenge.loginId, "").catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain(why);
    expect(message).not.toContain(ACCOUNT_TOKEN);
    expect(auth.accounts()).toEqual([]);
  });
});

describe("muse code requests", () => {
  const body = JSON.stringify({
    model: "muse-spark-1.3",
    tool_choice: "required",
    tools: [
      { type: "function", name: "bash", parameters: {} },
      { type: "function", name: "x".repeat(64), parameters: {} },
    ],
    input: [{ type: "function_call", name: "bash", call_id: "c1", arguments: "{}" }],
  });

  it.each([true, false])("sends store:%s as chosen", (store) => {
    const request = museCodeRequest(new Headers(), body, store);
    expect(JSON.parse(request.body as string)["store"]).toBe(store);
  });

  it("prefixes function tools, drops tool_choice and leaves over-long names alone", () => {
    const parsed = JSON.parse(museCodeRequest(new Headers(), body, false).body as string);
    expect(parsed.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "_bash",
      "x".repeat(64),
    ]);
    expect(parsed.input[0].name).toBe("_bash");
    expect(parsed).not.toHaveProperty("tool_choice");
  });

  it("maps declared tool names back across chunk boundaries", async () => {
    const { prefixed } = museCodeRequest(new Headers(), body, false);
    const event = `data: {"type":"response.output_item.done","item":{"name":"_bash"}}\n\ndata: {"item":{"name":"_other"}}\n`;
    const cut = event.indexOf("bash") + 2;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(event.slice(0, cut)));
        controller.enqueue(new TextEncoder().encode(event.slice(cut)));
        controller.close();
      },
    });
    const text = await museCodeResponse(new Response(stream), prefixed).text();
    expect(text).toContain('"name":"bash"');
    expect(text).toContain('"name":"_other"');
  });

  it("is a Responses host with a model listing", () => {
    const provider = RESPONSES_PROVIDERS.find((entry) => entry.id === "muse-code");
    expect(provider?.label).toBe("Muse Code");
    expect(provider?.modelsUrl).toBe("https://api.meta.ai/v1/models");
  });
});
