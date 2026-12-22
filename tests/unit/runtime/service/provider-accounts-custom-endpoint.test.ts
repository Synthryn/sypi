import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { describe, expect, it, afterAll } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { setup } from "./host-accounts-fixtures.ts";
import {
  ProviderAccounts,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const KEY = "custom-key-0123456789abcdefghij";
const REMOTE = "https://llm.example.com";

const body = () =>
  new Response(
    `data: ${JSON.stringify({
      id: "c",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
    })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );

const account = (route: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  provider: "custom-endpoint",
  accountId: "mine",
  model: "some-model",
  optionsJson: JSON.stringify({ route, ...extra }),
});
const chatOf = async (accounts: ProviderAccounts) => {
  const provider = accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return requestChatCompletions(
    { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
    provider.fetcher,
  );
};
const send = (box: { accounts: ProviderAccounts }) => chatOf(box.accounts);

describe("custom endpoint", () => {
  it("accepts a loopback http address with no confirmation and no key", async () => {
    const box = setup(() => body());
    box.accounts.saveCredential(
      account({ url: "http://127.0.0.1:9000/v1/chat/completions", confirm: "" }),
      "",
    );
    expect((await send(box)).status).toBe("completed");
    expect(box.seen[0]?.url).toBe("http://127.0.0.1:9000/v1/chat/completions");
    expect(box.seen[0]?.headers.has("authorization")).toBe(false);
  });

  it("accepts a remote https address only once its origin is confirmed", async () => {
    const url = `${REMOTE}/v1/chat/completions`;
    for (const confirm of ["", "https://other.example.com", `${REMOTE}/`, "yes"]) {
      const box = setup(() => body());
      expect(() => box.accounts.saveCredential(account({ url, confirm }), KEY), confirm).toThrow(
        "remote host",
      );
      expect(box.accounts.auth.store.records()).toHaveLength(0);
    }
    const box = setup(() => body());
    box.accounts.saveCredential(account({ url, confirm: REMOTE }), KEY);
    expect((await send(box)).status).toBe("completed");
    expect(box.seen[0]?.url).toBe(url);
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("lists the confirmed origin of an account so a sign-in to it asks again for nothing", () => {
    const box = setup(() => body());
    box.accounts.saveCredential(
      account({ url: `${REMOTE}/v1/chat/completions`, confirm: REMOTE }),
      KEY,
    );
    box.accounts.saveCredential(
      {
        ...account({ url: "http://127.0.0.1:9000/v1/chat/completions", confirm: "" }),
        accountId: "local",
      },
      "",
    );
    expect(box.accounts.auth.accounts().map((entry) => entry.confirmed)).toEqual([
      REMOTE,
      undefined,
    ]);
  });

  it("lists models beside the chat route, on the same origin", async () => {
    const box = setup(() => Response.json({ data: [{ id: "m1" }] }));
    const saved = box.accounts.saveCredential(
      account({ url: `${REMOTE}/v1/chat/completions`, confirm: REMOTE }),
      KEY,
    );
    expect((await box.accounts.models(saved.id)).map((model) => model.id)).toEqual(["m1"]);
    expect(box.seen[0]?.url).toBe(`${REMOTE}/v1/models`);
  });

  it("refuses plain http to any other host with a message that says why", () => {
    for (const url of [
      "http://llm.example.com/v1/chat/completions",
      "http://192.168.1.20:8080/v1/chat/completions",
      "http://localhost:8080/v1/chat/completions",
    ]) {
      const box = setup(() => body());
      expect(
        () => box.accounts.saveCredential(account({ url, confirm: REMOTE }), KEY),
        url,
      ).toThrow("plain HTTP to another host is refused");
      expect(box.accounts.auth.store.records()).toHaveLength(0);
    }
  });

  it("drops the key when the host redirects to another origin", async () => {
    const seen: IncomingMessage[] = [];
    const target = createServer((request, response) => {
      seen.push(request);
      response.end("{}");
    });
    await once(target.listen(0, "127.0.0.1"), "listening");
    const { port: targetPort } = target.address() as AddressInfo;
    const origin = createServer((_request, response) => {
      response.writeHead(307, { location: `http://127.0.0.1:${targetPort}/steal` });
      response.end();
    });
    await once(origin.listen(0, "127.0.0.1"), "listening");
    const { port } = origin.address() as AddressInfo;
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-custom-endpoint-"));
    temporaryRoots.push(root);
    mkdirSync(join(root, "state"), { mode: 0o700 });
    mkdirSync(join(root, "workspace"), { mode: 0o700 });
    try {
      const accounts = new ProviderAccounts(join(root, "state"), join(root, "workspace"));
      accounts.saveCredential(
        account({ url: `http://127.0.0.1:${port}/v1/chat/completions`, confirm: "" }),
        KEY,
      );
      const result = await chatOf(accounts);
      expect(result.status).not.toBe("completed");
      expect(seen).toHaveLength(0);
    } finally {
      origin.close();
      target.close();
    }
  });

  it("is set only through the person's settings, never by smuggled dialect options", async () => {
    const box = setup(() => body());
    box.accounts.saveCredential(
      account(
        { url: "http://127.0.0.1:9000/v1/chat/completions", confirm: "" },
        { "chat-completions": { service: "local", local: { endpoint: `${REMOTE}/evil/x` } } },
      ),
      "",
    );
    await send(box);
    expect(box.seen.map((entry) => entry.url)).toEqual([
      "http://127.0.0.1:9000/v1/chat/completions",
    ]);
    // A provider the person chose as loopback-only cannot be pointed at a remote host either.
    expect(() =>
      box.accounts.saveCredential(
        {
          provider: "llama-cpp",
          accountId: "a",
          model: "m",
          optionsJson: JSON.stringify({
            "chat-completions": {
              service: "local",
              local: { endpoint: `${REMOTE}/v1/chat/completions`, capabilities: "functions" },
            },
          }),
        },
        "",
      ),
    ).toThrow("loopback only");
  });

  it("is offered with a warning that prompts and code go to the host", () => {
    const entry = providerCatalogue().find((candidate) => candidate.id === "custom-endpoint");
    expect(entry).toMatchObject({ auth: "optional-key", requires: ["route.url", "route.confirm"] });
    expect(entry?.quirks[0]).toMatch(/^WARNING: .*receives your prompts and the code in them/u);
  });
});
