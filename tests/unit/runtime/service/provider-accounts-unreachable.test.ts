import { expect, it } from "vitest";
import { ProxyConnectError } from "../../../../packages/runtime/src/network-proxy.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { connectionNeverMade } from "../../../../packages/runtime/src/service/application/transcript.ts";
import { setup } from "./host-accounts-fixtures.ts";

async function sendFailing(failure: () => Error): Promise<unknown> {
  const { accounts } = setup(() => {
    throw failure();
  });
  accounts.saveCredential(
    {
      provider: "groq",
      accountId: "groq-a",
      model: chatProvider("groq")?.defaultModel ?? "",
      optionsJson: "",
    },
    "sk-key-a-0123456789",
  );
  const provider = accounts.providers()[0];
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return provider
    .fetcher("https://api.groq.com/openai/v1/chat/completions", { method: "POST" })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
}

const messages = (error: unknown): string[] => {
  const seen: string[] = [];
  for (let cause = error; cause instanceof Error; cause = cause.cause) seen.push(cause.message);
  return seen;
};

const refused = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED 10.9.9.9:443 /secret/path"), {
      code: "ECONNREFUSED",
    }),
  });

it("names a provider it could not connect to, so the turn reads as never sent", async () => {
  const error = await sendFailing(refused);
  expect(messages(error).join("\n")).toContain("Could not reach Groq: the connection was refused");
  expect(messages(error).join("\n")).not.toContain("/secret/path");
  expect(connectionNeverMade(error)).toBe(true);
});

it("names the proxy, not the provider, when the proxy is what refused", async () => {
  const error = await sendFailing(
    () =>
      new TypeError("fetch failed", {
        cause: new ProxyConnectError(
          new URL("http://me:hunter2@proxy.lan:3128"),
          Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        ),
      }),
  );
  const text = messages(error).join("\n");
  expect(text).toContain(
    "Could not reach Groq through proxy proxy.lan:3128: the connection was refused",
  );
  expect(text).not.toContain("hunter2");
  expect(connectionNeverMade(error)).toBe(true);
});

it("keeps a send that failed after connecting a transport failure, not an unreachable provider", async () => {
  const error = await sendFailing(() => new TypeError("terminated"));
  expect(messages(error).join("\n")).toContain("Provider transport failed (TypeError)");
  expect(connectionNeverMade(error)).toBe(false);
});
