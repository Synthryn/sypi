import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import {
  ProviderAccounts,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";

interface Seen {
  url: string;
  headers: Headers;
  body: string;
}

function setup(respond: (seen: Seen, index: number) => Response) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plan-accounts-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const seen: Seen[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const entry = {
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    seen.push(entry);
    return respond(entry, seen.length - 1);
  };
  return { accounts: new ProviderAccounts(state, workspace, fetcher), seen };
}

const account = (provider: string) => ({
  provider,
  accountId: `${provider}-main`,
  model: chatProvider(provider)?.models[0]?.id ?? "",
  optionsJson: "",
});
const sign = (box: ReturnType<typeof setup>, provider: string, expiresAt: number) =>
  box.accounts.auth.store.save(box.accounts.binding(account(provider)), {
    type: "oauth",
    accessToken: "plan-access-token",
    refreshToken: "plan-refresh-token",
    expiresAt,
  });
const FAR = Date.now() + 86_400_000;
const sse = (text: string) =>
  new Response(
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );

async function send(box: ReturnType<typeof setup>) {
  const provider = box.accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
    provider.fetcher,
  );
}

describe("plan provider accounts", () => {
  it("sends a Copilot subscription token with the identity headers the host requires", async () => {
    const box = setup(() => sse("ok"));
    sign(box, "github-copilot", FAR);
    await send(box);
    expect(box.seen[0]?.url).toBe("https://api.githubcopilot.com/chat/completions");
    expect(box.seen[0]?.headers.get("authorization")).toBe("Bearer plan-access-token");
    expect(box.seen[0]?.headers.get("copilot-integration-id")).toBe("copilot-chat");
    expect(box.accounts.auth.accounts()[0]).toMatchObject({ billing: "subscription" });
  });

  it("gives each Kimi Code account its own stable device id", async () => {
    const box = setup(() => sse("ok"));
    sign(box, "kimi-code", FAR);
    await send(box);
    await send(box);
    const [first, second] = box.seen.map((entry) => entry.headers.get("x-msh-device-id"));
    expect(first).toMatch(/^[0-9a-f]{32}$/u);
    expect(second).toBe(first);
    expect(box.seen[0]?.url).toBe("https://api.kimi.com/coding/v1/chat/completions");
  });

  it("refreshes an expired Kimi Code token before sending", async () => {
    const box = setup((seen) =>
      seen.url.endsWith("/api/oauth/token")
        ? Response.json({
            access_token: "rotated-access",
            refresh_token: "rotated-refresh",
            expires_in: 3600,
          })
        : sse("ok"),
    );
    sign(box, "kimi-code", Date.now() - 1000);
    await send(box);
    expect(new URLSearchParams(box.seen[0]?.body).get("refresh_token")).toBe("plan-refresh-token");
    expect(box.seen[1]?.headers.get("authorization")).toBe("Bearer rotated-access");
  });

  it("offers device login in the catalogue only where the host has it", () => {
    const entries = new Map(providerCatalogue().map((entry) => [entry.id, entry]));
    expect(entries.get("github-copilot")?.login).toBe("device-code");
    expect(entries.get("kimi-code")?.login).toBe("device-code");
    expect(entries.get("qwen-portal")?.login).toBeUndefined();
    expect(entries.get("minimax-code")?.auth).toBe("api-key");
    expect(entries.get("alibaba-coding-plan-cn")?.status).toBe("offline-tested");
  });

  it("classifies a 401 as auth, a 500 as provider error and a 429 as rate limit", async () => {
    // A 401 is retried once with the credential the auth layer hands back; the 429 pauses the account.
    const statuses = [401, 401, 500, 429];
    const box = setup((_, index) => new Response("{}", { status: statuses[index] ?? 500 }));
    sign(box, "github-copilot", FAR);
    const results = [await send(box), await send(box), await send(box)];
    expect(
      results.map((result) => (result.status === "completed" ? "completed" : result.error?.kind)),
    ).toEqual(["unauthorized", "http", "rate-limited"]);
  });

  it("pauses the account by the backoff schedule when a 429 states nothing, and by Retry-After when it does", async () => {
    const replies = [
      new Response("{}", { status: 429 }),
      new Response("{}", { status: 429, headers: { "retry-after": "7" } }),
    ];
    const box = setup((_, index) => replies[index] ?? sse("ok"));
    box.accounts.pause.setUnstatedBackoff([30, 120]);
    box.accounts.pause.setJitter(0);
    sign(box, "kimi-code", FAR);
    await send(box);
    const [first] = box.accounts.pause.pauses();
    expect(
      Date.parse(first?.resetsAt ?? "") - Date.parse(first?.pausedAt ?? ""),
    ).toBeGreaterThanOrEqual(29_000);
    expect(
      Date.parse(first?.resetsAt ?? "") - Date.parse(first?.pausedAt ?? ""),
    ).toBeLessThanOrEqual(31_000);
    box.accounts.pause.resume(first?.key ?? "");
    await send(box);
    const [second] = box.accounts.pause.pauses();
    expect(Date.parse(second?.resetsAt ?? "") - Date.now()).toBeLessThanOrEqual(7_100);
    expect(Date.parse(second?.resetsAt ?? "") - Date.now()).toBeGreaterThan(5_000);
  });
});
