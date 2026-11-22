import { expect, it } from "vitest";
import { askSide } from "./side-question.ts";

const chunk = (text: string) =>
  new Response(
    `data: ${JSON.stringify({ id: "r", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
const base = {
  provider: "chat-completions",
  selection: { accountId: "a", apiKey: "sk-side-secret", model: "m" },
  chat: { service: "openai" },
  question: "What is a monad?",
} as const;

it("sends one tool-free request and returns the answer text", async () => {
  const bodies: Record<string, unknown>[] = [];
  const answer = await askSide({
    ...base,
    fetcher: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return chunk("A monoid in the category of endofunctors.");
    },
  });
  expect(answer).toEqual({
    status: "answered",
    text: "A monoid in the category of endofunctors.",
  });
  expect(bodies).toHaveLength(1);
  expect(bodies[0]?.["tools"]).toBeUndefined();
  expect(JSON.stringify(bodies[0]?.["messages"])).toContain("What is a monad?");
});

it("reports a provider failure instead of an empty answer", async () => {
  const answer = await askSide({
    ...base,
    fetcher: async () => new Response("nope", { status: 500 }),
  });
  expect(answer.status).toBe("failed");
});

it("reports cancellation when the signal aborts the request", async () => {
  const controller = new AbortController();
  const pending = askSide({
    ...base,
    signal: controller.signal,
    fetcher: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  });
  controller.abort();
  expect(await pending).toEqual({ status: "cancelled" });
});
