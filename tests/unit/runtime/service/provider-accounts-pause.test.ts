import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

/** Two groq accounts over a fetcher that answers 429 with a stated wait until told otherwise. */
function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-pause-accounts-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const sent: string[] = [];
  const box = { limited: true };
  const fetcher = async (_input: string | URL | Request, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get("authorization") ?? "");
    return box.limited
      ? new Response("slow down", { status: 429, headers: { "retry-after": "3600" } })
      : Response.json({ choices: [{ message: { content: "ok" } }] });
  };
  const accounts = new ProviderAccounts(state, workspace, fetcher, undefined, {});
  const model = chatProvider("groq")?.models[0]?.id ?? "";
  for (const id of ["a", "b"])
    accounts.saveCredential(
      { provider: "groq", accountId: `groq-${id}`, model, optionsJson: "" },
      `sk-key-${id}-0123456789`,
    );
  /** Sends one request as account `id` (`a` or `b`); settles however it ends. */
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
  return { accounts, sent, box, send };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

it("a rate limit with a stated wait pauses that account and holds its next request, not another account's", async () => {
  const t = setup();
  await t.send("a");
  const [paused] = t.accounts.pause.pauses();
  expect(paused).toMatchObject({ provider: "groq", accountId: "groq-a" });
  const held = t.send("a");
  await tick();
  expect(t.sent).toHaveLength(1);
  t.box.limited = false;
  await t.send("b");
  expect(t.sent).toEqual(["Bearer sk-key-a-0123456789", "Bearer sk-key-b-0123456789"]);
  expect(t.accounts.pause.resume(paused?.key ?? "")).toBe(true);
  await held;
  expect(t.sent.at(-1)).toBe("Bearer sk-key-a-0123456789");
  expect(t.sent).toHaveLength(3);
  expect(t.accounts.pause.pauses()).toEqual([]);
});

it("cancelling the pause fails the held request without sending it", async () => {
  const t = setup();
  await t.send("a");
  const held = t.send("a");
  await tick();
  const [paused] = t.accounts.pause.pauses();
  expect(t.accounts.pause.cancel(paused?.key ?? "")).toBe(true);
  await held;
  expect(t.sent).toHaveLength(1);
  expect(t.accounts.pause.pauses()).toEqual([]);
});

it("announces the pause and its end to the runtime's listeners", async () => {
  const t = setup();
  const sizes: number[] = [];
  t.accounts.pause.onChange((event) => void sizes.push(event.pauses.length));
  await t.send("a");
  t.accounts.pause.resume(t.accounts.pause.pauses()[0]?.key ?? "");
  expect(sizes).toEqual([1, 0]);
});
