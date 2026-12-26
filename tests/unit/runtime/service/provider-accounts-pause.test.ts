import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { retryingFetch } from "../../../../packages/runtime/src/providers/_shared/transient-retry.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { setup } from "./host-accounts-fixtures.ts";

/** Two groq accounts whose host answers 429 with a stated wait while `box.limited` is set. */
function limitedAccounts() {
  const box = { limited: true };
  const { accounts, seen } = setup(() =>
    box.limited
      ? new Response("slow down", { status: 429, headers: { "retry-after": "3600" } })
      : Response.json({ choices: [{ message: { content: "ok" } }] }),
  );
  const model = chatProvider("groq")?.defaultModel ?? "";
  for (const id of ["a", "b"])
    accounts.saveCredential(
      { provider: "groq", accountId: `groq-${id}`, model, optionsJson: "" },
      `sk-key-${id}-0123456789`,
    );
  const send = (id: string) => {
    const provider = accounts
      .providers()
      .find((entry) => entry.selection.accountId === `groq-${id}`);
    if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
    return requestChatCompletions(
      { ...provider, body: { messages: [{ role: "user", content: "hi" }] } },
      provider.fetcher,
    ).then(
      () => undefined,
      () => undefined,
    );
  };
  const sent = () => seen.map((entry) => entry.headers.get("authorization"));
  return { accounts, sent, box, send };
}

it("a rate limit with a stated wait pauses that account and holds its next request, not another account's", async () => {
  const t = limitedAccounts();
  await t.send("a");
  const [paused] = t.accounts.pause.pauses();
  expect(paused).toMatchObject({ provider: "groq", accountId: "groq-a" });
  const held = t.send("a");
  await setImmediate();
  expect(t.sent()).toHaveLength(1);
  t.box.limited = false;
  await t.send("b");
  expect(t.sent()).toEqual(["Bearer sk-key-a-0123456789", "Bearer sk-key-b-0123456789"]);
  expect(t.accounts.pause.resume(paused?.key ?? "")).toBe(true);
  await held;
  expect(t.sent().at(-1)).toBe("Bearer sk-key-a-0123456789");
  expect(t.sent()).toHaveLength(3);
  expect(t.accounts.pause.pauses()).toEqual([]);
});

it("cancelling the pause fails the held request without sending it", async () => {
  const t = limitedAccounts();
  await t.send("a");
  const held = t.send("a");
  await setImmediate();
  const [paused] = t.accounts.pause.pauses();
  expect(t.accounts.pause.cancel(paused?.key ?? "")).toBe(true);
  await held;
  expect(t.sent()).toHaveLength(1);
  expect(t.accounts.pause.pauses()).toEqual([]);
});

it("announces the pause and its end to the runtime's listeners", async () => {
  const t = limitedAccounts();
  const sizes: number[] = [];
  t.accounts.pause.onChange((event) => void sizes.push(event.pauses.length));
  await t.send("a");
  t.accounts.pause.resume(t.accounts.pause.pauses()[0]?.key ?? "");
  expect(sizes).toEqual([1, 0]);
});

it("an API key's rate limit without a stated wait holds only the request that met it", async () => {
  const replies = [
    new Response("slow down", { status: 429 }),
    Response.json({}),
    Response.json({}),
  ];
  const { accounts, seen } = setup(() => replies.shift() ?? new Response(null, { status: 500 }));
  const model = chatProvider("groq")?.defaultModel ?? "";
  accounts.saveCredential(
    { provider: "groq", accountId: "groq-a", model, optionsJson: "" },
    "sk-key-a-0123456789",
  );
  const provider = accounts.providers().find((entry) => entry.selection.accountId === "groq-a");
  if (provider === undefined) throw new Error("expected the account");
  let release!: () => void;
  const waits: number[] = [];
  const send = retryingFetch(
    provider,
    () => ({ maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 30_000 }),
    { stall: () => ({ firstEventMs: 0, idleMs: 0 }), oversizeBytes: 0 },
    {
      now: () => 0,
      random: () => 1,
      sleep: (ms) => {
        waits.push(ms);
        return new Promise((resolve) => (release = resolve));
      },
    },
  );
  const url = "https://api.groq.com/openai/v1/chat/completions";
  const limited = send(url, { method: "POST", body: "{}" });
  await vi.waitFor(() => expect(waits).toEqual([1000]));
  expect(accounts.pause.pauses()).toEqual([]);
  expect((await send(url, { method: "POST", body: "{}" })).status).toBe(200);
  expect(seen).toHaveLength(2);
  release();
  expect((await limited).status).toBe(200);
  expect(seen).toHaveLength(3);
});
