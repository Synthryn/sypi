import { describe, expect, it } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { FAR, setup, signIn, type Box } from "./host-accounts-fixtures.ts";
import { providerCatalogue } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const TOKEN = "gho_enterprise-token-0123456789abcdefghij";
const chunk = {
  id: "c",
  object: "chat.completion.chunk",
  created: 1,
  model: "m",
  choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
};
const reply = () =>
  new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const account = (domain: string) => ({
  provider: "github-copilot-enterprise",
  accountId: "ghe-main",
  model: "gpt-4.1",
  optionsJson: JSON.stringify({ route: { domain } }),
});
const open = (box: Box, domain: string) => {
  signIn(box, account(domain), {
    type: "oauth",
    accessToken: TOKEN,
    refreshToken: TOKEN,
    expiresAt: FAR,
  });
  const provider = box.accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
    provider.fetcher,
  );
};

describe("GitHub Copilot Enterprise accounts", () => {
  it("sends chat requests to the instance's Copilot host with the plan identity headers", async () => {
    const box = setup(() => reply());
    const result = await open(box, "octo.ghe.com");
    expect(box.seen[0]?.url).toBe("https://copilot-api.octo.ghe.com/chat/completions");
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(box.seen[0]?.headers.get("copilot-integration-id")).toBe("copilot-chat");
    expect(result.status).toBe("completed");
  });

  it("changes where requests go when the account's domain changes", async () => {
    const urls: string[] = [];
    for (const domain of ["octo.ghe.com", "copilot-api.corp.example.com"]) {
      const box = setup(() => reply());
      await open(box, domain);
      urls.push(box.seen[0]?.url ?? "");
    }
    expect(urls).toEqual([
      "https://copilot-api.octo.ghe.com/chat/completions",
      "https://copilot-api.corp.example.com/chat/completions",
    ]);
  });

  it("refuses a domain that is public GitHub, an address with a path, or missing", () => {
    for (const domain of [
      "github.com",
      "api.github.com",
      "evil.example/x",
      "nodot",
      "a b.example.com",
    ]) {
      const box = setup(() => reply());
      expect(() => open(box, domain), domain).toThrow("account settings");
    }
    // No setting at all is refused too: the host cannot be guessed.
    const box = setup(() => reply());
    expect(() =>
      signIn(
        box,
        { ...account("octo.ghe.com"), optionsJson: "" },
        {
          type: "oauth",
          accessToken: TOKEN,
          refreshToken: TOKEN,
          expiresAt: FAR,
        },
      ),
    ).toThrow("account settings");
  });

  it("is offered in the catalogue with the device login and the setting it needs", () => {
    const entry = providerCatalogue().find(
      (candidate) => candidate.id === "github-copilot-enterprise",
    );
    expect(entry).toMatchObject({
      login: "device-code",
      requires: ["route.domain"],
      status: "offline-tested",
    });
  });
});
