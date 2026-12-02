import { expect, it } from "vitest";
import {
  retryingFetch,
  type RetryClock,
  type TransientRetryPolicy,
} from "../../../../../packages/runtime/src/providers/_shared/transient-retry.ts";

const policy: TransientRetryPolicy = { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 30_000 };

/** A clock that records the waits instead of sleeping, with jitter fixed at its top. */
function clock() {
  const waits: number[] = [];
  const fake: RetryClock = {
    now: () => Date.parse("2026-01-01T00:00:00Z"),
    random: () => 1,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
  return { fake, waits };
}

const reset = () =>
  Object.assign(new Error("Provider transport failed"), { code: "ECONNRESET" as const });

const limited = (seconds: string) =>
  new Response("slow down", { status: 429, headers: { "retry-after": seconds } });

/** Answers each call from `script`: an Error is thrown, a Response is returned. */
function transport(script: (Response | Error)[]) {
  const calls: (string | undefined)[] = [];
  const send: typeof fetch = (_input, init) => {
    calls.push(typeof init?.body === "string" ? init.body : undefined);
    const next = script.shift();
    if (next === undefined) throw new Error("script ran out");
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { send, calls };
}

it("sends again, with the same body, after a connection reset before any reply", async () => {
  const { fake, waits } = clock();
  const t = transport([reset(), new Response("ok")]);
  const reply = await retryingFetch(
    t.send,
    () => policy,
    fake,
  )("https://p/v1", {
    method: "POST",
    body: "payload",
  });
  expect(await reply.text()).toBe("ok");
  expect(t.calls).toEqual(["payload", "payload"]);
  expect(waits).toEqual([1000]);
});

it("doubles the wait up to the cap and then gives up with the last failure", async () => {
  const { fake, waits } = clock();
  const t = transport([503, 503, 503, 503].map((status) => new Response("busy", { status })));
  const reply = await retryingFetch(
    t.send,
    () => ({ maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 3000 }),
    fake,
  )("https://p/v1", { method: "POST", body: "x" });
  expect(reply.status).toBe(503);
  expect(await reply.text()).toBe("busy");
  expect(waits).toEqual([1000, 2000, 3000]);
  expect(t.calls).toHaveLength(4);
});

it("honours a stated Retry-After, and leaves a longer one to the caller", async () => {
  const { fake, waits } = clock();
  const short = transport([limited("7"), new Response("ok")]);
  expect(
    (await retryingFetch(short.send, () => policy, fake)("https://p", { body: "x" })).status,
  ).toBe(200);
  expect(waits).toEqual([7000]);

  const long = transport([limited("600")]);
  expect(
    (await retryingFetch(long.send, () => policy, fake)("https://p", { body: "x" })).status,
  ).toBe(429);
  expect(long.calls).toHaveLength(1);
});

it("does not retry a rate limit that states no wait, a refusal, or a failure it cannot classify", async () => {
  const { fake, waits } = clock();
  for (const first of [
    new Response("", { status: 429 }),
    new Response("", { status: 400 }),
    new Response("", { status: 401 }),
  ]) {
    const t = transport([first]);
    const reply = await retryingFetch(t.send, () => policy, fake)("https://p", { body: "x" });
    expect(reply).toBe(first);
    expect(t.calls).toHaveLength(1);
  }
  const t = transport([new Error("certificate rejected")]);
  await expect(
    retryingFetch(t.send, () => policy, fake)("https://p", { body: "x" }),
  ).rejects.toThrow("certificate rejected");
  expect(waits).toEqual([]);
});

it("never sends again once a reply has been handed back, even if its stream then fails", async () => {
  const { fake, waits } = clock();
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: partial"));
      controller.error(reset());
    },
  });
  const t = transport([new Response(broken, { status: 200 })]);
  const reply = await retryingFetch(t.send, () => policy, fake)("https://p", { body: "x" });
  await expect(reply.text()).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(t.calls).toHaveLength(1);
  expect(waits).toEqual([]);
});

it("sends once when retries are off, or when the body cannot be replayed", async () => {
  const { fake } = clock();
  const off = transport([reset()]);
  await expect(
    retryingFetch(
      off.send,
      () => ({ ...policy, maxAttempts: 0 }),
      fake,
    )("https://p", { body: "x" }),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(off.calls).toHaveLength(1);

  const streamed = transport([reset()]);
  await expect(
    retryingFetch(
      streamed.send,
      () => policy,
      fake,
    )("https://p", {
      method: "POST",
      body: new ReadableStream(),
      duplex: "half",
    } as RequestInit),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(streamed.calls).toHaveLength(1);
});

it("reads the policy for each request, so a changed setting applies to the next one", async () => {
  const { fake } = clock();
  let current = policy;
  const send = retryingFetch(
    transport([reset(), new Response("ok"), reset()]).send,
    () => current,
    fake,
  );
  expect((await send("https://p", { body: "x" })).status).toBe(200);
  current = { ...policy, maxAttempts: 0 };
  await expect(send("https://p", { body: "x" })).rejects.toMatchObject({ code: "ECONNRESET" });
});

it("stops waiting when the request is cancelled", async () => {
  const controller = new AbortController();
  const waiting: RetryClock = {
    now: () => 0,
    random: () => 1,
    sleep: (_ms, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      ),
  };
  const t = transport([reset(), new Response("never")]);
  const pending = retryingFetch(
    t.send,
    () => policy,
    waiting,
  )("https://p", {
    body: "x",
    signal: controller.signal,
  });
  await Promise.resolve();
  controller.abort(new Error("stopped"));
  await expect(pending).rejects.toThrow("stopped");
  expect(t.calls).toHaveLength(1);
});
