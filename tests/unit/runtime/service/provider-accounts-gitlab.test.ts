import { beforeEach, describe, expect, it } from "vitest";
import { requestMessages } from "../../../../packages/runtime/src/providers/_dialects/messages.ts";
import { requestResponses } from "../../../../packages/runtime/src/providers/_dialects/responses.ts";
import { clearDirectAccess } from "../../../../packages/runtime/src/providers/gitlab-duo/index.ts";
import { answer, requestBody } from "../providers/native-fixtures.ts";
import { nativeProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { FAR, setup, signIn, type Box, type Seen } from "./host-accounts-fixtures.ts";

const GITLAB_TOKEN = "glpat-synthetic-token-0123456789";
const GATEWAY_TOKEN = "gateway-token-synthetic-0123456789";
const DIRECT = "https://gitlab.com/api/v4/ai/third_party_agents/direct_access";
const descriptor = (id: string) => {
  const found = nativeProvider(id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};

/** GitLab's answers: a gateway token with the headers it travels with, then the proxied model reply. */
function gateway(id: string, rejectFirst = false) {
  let proxied = 0;
  return (seen: Seen) => {
    if (seen.url === DIRECT)
      return Response.json({
        token: GATEWAY_TOKEN,
        headers: { "X-Gitlab-Realm": "saas", "X-Gitlab-Global-User-Id": "user-1" },
      });
    proxied++;
    return rejectFirst && proxied === 1
      ? new Response("{}", { status: 401 })
      : answer(descriptor(id));
  };
}
beforeEach(() => clearDirectAccess());

function send(box: Box, id: string, model: string, key = GITLAB_TOKEN) {
  signIn(box, { provider: id, accountId: "duo-main", model }, { type: "api-key", apiKey: key });
  const provider = box.accounts.providers().at(-1);
  const body = requestBody(descriptor(id));
  if (provider?.kind === "messages")
    return requestMessages({ selection: provider.selection, body }, provider.fetcher);
  if (provider?.kind === "responses")
    return requestResponses({ selection: provider.selection, body }, provider.fetcher);
  throw new Error("unexpected provider kind");
}
const bodyOf = (seen: Seen | undefined) =>
  JSON.parse(seen?.body ?? "{}") as Record<string, unknown>;

describe("GitLab Duo accounts", () => {
  it("exchanges the GitLab token for a gateway token and sends Claude requests through the proxy", async () => {
    const box = setup(gateway("gitlab-duo"));
    const result = await send(box, "gitlab-duo", "duo-chat-sonnet-4-5");
    expect(box.seen[0]).toMatchObject({ url: DIRECT, method: "POST" });
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${GITLAB_TOKEN}`);
    expect(bodyOf(box.seen[0])).toEqual({ feature_flags: { DuoAgentPlatformNext: true } });
    const proxied = box.seen[1];
    expect(proxied?.url).toBe("https://cloud.gitlab.com/ai/v1/proxy/anthropic/v1/messages");
    expect(proxied?.headers.get("authorization")).toBe(`Bearer ${GATEWAY_TOKEN}`);
    expect(proxied?.headers.get("x-gitlab-realm")).toBe("saas");
    expect(proxied?.headers.has("x-api-key")).toBe(false);
    expect(bodyOf(proxied)["model"]).toBe("claude-sonnet-4-5-20250929");
    expect(result.status).toBe("completed");
  });

  it("reuses the gateway token for later requests and exchanges again after a 401", async () => {
    const box = setup(gateway("gitlab-duo", true));
    await send(box, "gitlab-duo", "duo-chat-sonnet-4-5");
    expect(box.seen.map((seen) => (seen.url === DIRECT ? "direct" : "proxy"))).toEqual([
      "direct",
      "proxy",
      "direct",
      "proxy",
    ]);
    clearDirectAccess();
    const next = setup(gateway("gitlab-duo"));
    await send(next, "gitlab-duo", "duo-chat-sonnet-4-5");
    await send(next, "gitlab-duo", "duo-chat-sonnet-4-5");
    expect(next.seen.filter((seen) => seen.url === DIRECT)).toHaveLength(1);
  });

  it("serves OpenAI models over the Responses proxy with the upstream model id", async () => {
    const box = setup(gateway("gitlab-duo-openai"));
    const result = await send(box, "gitlab-duo-openai", "duo-chat-gpt-5-codex");
    expect(box.seen[1]?.url).toBe("https://cloud.gitlab.com/ai/v1/proxy/openai/v1/responses");
    expect(bodyOf(box.seen[1])["model"]).toBe("gpt-5-codex");
    expect(result.status).toBe("completed");
  });

  it("reports a Duo account without access as a transport failure that names no secret", async () => {
    const box = setup(() => new Response("{}", { status: 403 }));
    const result = await send(box, "gitlab-duo", "duo-chat-sonnet-4-5");
    expect(result).toMatchObject({ status: "unknown", error: { kind: "transport" } });
    expect(JSON.stringify(result)).not.toContain(GITLAB_TOKEN);
  });

  it("never lets the gateway token reach a projection of the reply", async () => {
    const box = setup((seen) =>
      seen.url === DIRECT
        ? Response.json({ token: GATEWAY_TOKEN, headers: {} })
        : new Response(`data: {"type":"error","error":{"message":"${GATEWAY_TOKEN}"}}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          }),
    );
    const result = await send(box, "gitlab-duo", "duo-chat-sonnet-4-5");
    expect(JSON.stringify(result)).not.toContain(GATEWAY_TOKEN);
  });

  it("signs in only with a token it can use: OAuth records work like a pasted token", () => {
    const box = setup(gateway("gitlab-duo"));
    signIn(
      box,
      { provider: "gitlab-duo", accountId: "duo-oauth", model: "duo-chat-sonnet-4-6" },
      { type: "oauth", accessToken: GITLAB_TOKEN, refreshToken: "gl-refresh", expiresAt: FAR },
    );
    expect(box.accounts.auth.accounts()).toMatchObject([{ billing: "subscription" }]);
  });
});
