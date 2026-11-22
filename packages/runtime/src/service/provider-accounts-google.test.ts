import { describe, expect, it } from "vitest";
import { requestGenerateContent } from "../providers/_dialects/generate-content.ts";
import { parseProviderAuthResult } from "../../../protocol/src/provider-auth-contract.ts";
import { FAR, setup, signIn, sseOf, type Box } from "./host-accounts-fixtures.ts";
import { providerCatalogue } from "./provider-accounts.ts";

const PROJECT = "demo-project-1a2b3";
const TOKEN = "ya29.synthetic-access-token-0123456789";
const body = {
  contents: [{ role: "user", parts: [{ text: "Read the note." }] }],
  generationConfig: { maxOutputTokens: 512 },
};
const wrapped = (response: unknown) => ({ response, traceId: "trace-1" });
const ANSWER = [
  wrapped({
    candidates: [{ content: { role: "model", parts: [{ text: "Considering.", thought: true }] } }],
  }),
  wrapped({
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            { text: "Hello world" },
            { functionCall: { name: "read", args: { path: "note.txt" } } },
          ],
        },
        finishReason: "STOP",
      },
    ],
    usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
  }),
];

function open(box: Box, provider: string, model: string) {
  signIn(
    box,
    { provider, accountId: PROJECT, model },
    {
      type: "oauth",
      accessToken: TOKEN,
      refreshToken: "1//0synthetic-refresh-token-0123456789abcdef",
      expiresAt: FAR,
    },
  );
  const account = box.accounts.providers().at(-1);
  if (account?.kind !== "generate-content") throw new Error("expected a Gemini-wire provider");
  return account;
}
const send = (box: Box, provider: string, model: string) => {
  const account = open(box, provider, model);
  return requestGenerateContent({ selection: account.selection, body }, account.fetcher);
};
const sent = (box: Box, index = 0) =>
  JSON.parse(box.seen[index]?.body ?? "{}") as Record<string, unknown>;

describe("Gemini CLI account", () => {
  it("wraps the request for the Cloud project and unwraps the stream into text, calls and usage", async () => {
    const box = setup(() => sseOf(ANSWER));
    const result = await send(box, "google-gemini-cli", "gemini-2.5-pro");
    expect(box.seen[0]?.url).toBe(
      "https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse",
    );
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(box.seen[0]?.headers.has("x-goog-api-key")).toBe(false);
    expect(sent(box)).toEqual({ project: PROJECT, model: "gemini-2.5-pro", request: body });
    expect(result).toMatchObject({
      status: "completed",
      candidates: [
        {
          text: expect.stringContaining("Hello world"),
          functionCalls: [{ name: "read", args: { path: "note.txt" } }],
        },
      ],
      usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4 },
    });
    expect(JSON.stringify(result)).toContain("Considering.");
  });

  it("refreshes once on a 401 then classifies it, and maps 429 and 503 without retrying", async () => {
    const outcome = async (status: number) => {
      const box = setup((entry) =>
        entry.url === "https://oauth2.googleapis.com/token"
          ? Response.json({
              access_token: "ya29.rotated-access-token-0123456789",
              expires_in: 3600,
            })
          : new Response("{}", { status }),
      );
      const result = await send(box, "google-gemini-cli", "gemini-2.5-pro");
      return [result.status, "error" in result ? result.error.kind : "", box.seen.length];
    };
    // The refresh is a form post with the stored refresh token and the client's id and secret.
    expect(await outcome(401)).toEqual(["rejected", "unauthorized", 3]);
    expect(await outcome(429)).toEqual(["rejected", "rate-limited", 1]);
    expect(await outcome(503)).toEqual(["unknown", "http", 1]);
  });

  it("sends the rotated token after a refresh", async () => {
    const box = setup((entry, index) =>
      entry.url === "https://oauth2.googleapis.com/token"
        ? Response.json({ access_token: "ya29.rotated-access-token-0123456789", expires_in: 3600 })
        : index === 0
          ? new Response("{}", { status: 401 })
          : sseOf(ANSWER),
    );
    const result = await send(box, "google-gemini-cli", "gemini-2.5-pro");
    const form = new URLSearchParams(box.seen[1]?.body);
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toMatch(/^1\/\/0/u);
    expect(form.get("client_id")).toMatch(/\.apps\.googleusercontent\.com$/u);
    expect(box.seen[2]?.headers.get("authorization")).toBe(
      "Bearer ya29.rotated-access-token-0123456789",
    );
    expect(result.status).toBe("completed");
  });

  it("reports an in-band stream error as a provider failure, not as text", async () => {
    const box = setup(() =>
      sseOf([{ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota" } }]),
    );
    const result = await send(box, "google-gemini-cli", "gemini-2.5-pro");
    expect(result).toMatchObject({ status: "failed", error: { kind: "provider", code: 429 } });
  });

  it("takes no pasted key: only the browser sign-in yields a credential", () => {
    const box = setup(() => sseOf(ANSWER));
    expect(() =>
      box.accounts.saveCredential(
        {
          provider: "google-gemini-cli",
          accountId: PROJECT,
          model: "gemini-2.5-pro",
          optionsJson: "",
        },
        "AIzaSyD-synthetic-key",
      ),
    ).toThrow("signs in through the browser");
  });
});

describe("Antigravity account", () => {
  it("names the agent surface in the envelope and falls back to the sandbox host on a 503", async () => {
    const box = setup((_, index) =>
      index === 0 ? new Response("{}", { status: 503 }) : sseOf(ANSWER),
    );
    const result = await send(box, "google-antigravity", "claude-sonnet-4-6");
    expect(box.seen.map((entry) => entry.url)).toEqual([
      "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse",
      "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:streamGenerateContent?alt=sse",
    ]);
    const envelope = sent(box, 1);
    expect(envelope).toMatchObject({
      project: PROJECT,
      model: "claude-sonnet-4-6",
      userAgent: "antigravity",
    });
    expect(envelope["requestId"]).toMatch(/^agent\//u);
    expect((envelope["request"] as Record<string, unknown>)["sessionId"]).toMatch(/^-\d+$/u);
    expect(box.seen[1]?.headers.get("user-agent")).toMatch(/^antigravity\/hub\//u);
    expect(result.status).toBe("completed");
  });

  it("does not try the sandbox host for a failure that is the account's, such as a 403", async () => {
    const box = setup(() => new Response("{}", { status: 403 }));
    const result = await send(box, "google-antigravity", "gemini-3.1-pro-low");
    expect(box.seen).toHaveLength(1);
    expect(result).toMatchObject({ status: "rejected", error: { kind: "unauthorized" } });
  });
});

describe("sign-in catalogue and pause", () => {
  it("offers each browser sign-in with its method, and validates as protocol output", () => {
    const entries = providerCatalogue();
    const byId = (id: string) => entries.find((entry) => entry.id === id);
    expect(byId("google-gemini-cli")).toMatchObject({ auth: "login", login: "browser-code" });
    expect(byId("google-antigravity")).toMatchObject({ auth: "login", login: "browser-code" });
    expect(byId("zai-anthropic")).toMatchObject({ auth: "api-key", login: "browser-code" });
    expect(byId("gitlab-duo")).toMatchObject({ auth: "api-key", login: "browser-code" });
    expect(byId("devin")).toMatchObject({ auth: "api-key", login: "browser-code" });
    expect(byId("cursor")).toMatchObject({ auth: "api-key", login: "browser-poll" });
    expect(byId("google-antigravity")).toMatchObject({ routable: false });
    expect(byId("google-antigravity")?.refusal).toContain("terms");
    expect(
      parseProviderAuthResult({ accounts: [], providers: [], catalogue: entries }).catalogue,
    ).toHaveLength(entries.length);
  });

  it("pauses the account for the time the host's 429 states", async () => {
    const box = setup(() => new Response("{}", { status: 429, headers: { "retry-after": "40" } }));
    await send(box, "google-gemini-cli", "gemini-2.5-pro");
    const [pause] = box.accounts.pause.pauses();
    expect(pause?.key).toContain("google-gemini-cli");
    expect(Date.parse(pause?.resetsAt ?? "") - Date.now()).toBeGreaterThan(30_000);
  });
});
