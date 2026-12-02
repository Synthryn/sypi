import { describe, expect, it } from "vitest";
import { setup } from "../service/host-accounts-fixtures.ts";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  id: "c",
  object: "chat.completion.chunk",
  created: 1,
  model: "m",
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const stream = (deltas: Record<string, unknown>[]) =>
  new Response(
    [...deltas.map((delta) => chunk(delta)), chunk({}, "stop")]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );

async function run(
  service: "alibaba-coding-plan" | "alibaba-coding-plan-cn" | "alibaba-token-plan",
  thinking: unknown,
  deltas: Record<string, unknown>[] = [{ content: "ok" }],
) {
  const sent: Record<string, unknown>[] = [];
  const fetcher = (async (_: unknown, init?: RequestInit) => {
    sent.push(
      JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
    );
    return stream(deltas);
  }) as typeof fetch;
  const result = await requestChatCompletions(
    {
      selection: { accountId: "a", apiKey: "synthetic-alibaba-key-0123", model: "qwen3.7-plus" },
      body: { messages: [{ role: "user", content: "hi" }] },
      service,
      ...(thinking === undefined ? {} : { thinking }),
    } as never,
    fetcher,
  );
  return { result, body: sent[0] };
}

describe("Alibaba plan thinking switch", () => {
  it.each(["alibaba-coding-plan", "alibaba-coding-plan-cn", "alibaba-token-plan"] as const)(
    "sends enable_thinking as the account chose on %s, and nothing when it did not",
    async (service) => {
      expect((await run(service, { enabled: true })).body?.["enable_thinking"]).toBe(true);
      expect((await run(service, { enabled: false })).body?.["enable_thinking"]).toBe(false);
      expect(
        await run(service, undefined).then((reply) => "enable_thinking" in (reply.body ?? {})),
      ).toBe(false);
    },
  );

  it("takes streamed reasoning when thinking is on, and refuses it when the account switched it off", async () => {
    const reasoning = [{ reasoning_content: "Thinking." }, { content: "ok" }];
    expect((await run("alibaba-coding-plan", { enabled: true }, reasoning)).result).toMatchObject({
      status: "completed",
      text: "ok",
    });
    expect(
      (await run("alibaba-coding-plan", { enabled: false }, reasoning)).result.status,
    ).not.toBe("completed");
  });

  it("rejects a switch that is not a lone boolean, and the switch on a host that has none", async () => {
    for (const thinking of [{ enabled: "yes" }, { enabled: true, effort: "high" }, {}, null])
      await expect(run("alibaba-coding-plan", thinking), JSON.stringify(thinking)).rejects.toThrow(
        "Alibaba thinking",
      );
    await expect(
      requestChatCompletions(
        {
          selection: { accountId: "a", apiKey: "k-synthetic-0123456789", model: "grok" },
          body: { messages: [{ role: "user", content: "hi" }] },
          service: "xai",
          thinking: { enabled: true },
        } as never,
        async () => stream([]),
      ),
    ).rejects.toThrow("require their matching service");
  });

  it("is an account option: the switch in the account's options reaches the request body", async () => {
    const box = setup(() => stream([{ content: "ok" }]));
    box.accounts.saveCredential(
      {
        provider: "alibaba-coding-plan",
        accountId: "ali-main",
        model: "qwen3.7-plus",
        optionsJson: JSON.stringify({
          "chat-completions": { service: "alibaba-coding-plan", thinking: { enabled: true } },
        }),
      },
      "synthetic-alibaba-key-0123",
    );
    const provider = box.accounts.providers().at(-1);
    if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
    const result = await requestChatCompletions(
      { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
      provider.fetcher,
    );
    expect(result.status).toBe("completed");
    expect(JSON.parse(box.seen[0]?.body ?? "{}")).toMatchObject({ enable_thinking: true });
  });
});
