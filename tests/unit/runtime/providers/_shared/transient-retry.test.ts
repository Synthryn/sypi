import { expect, it, vi } from "vitest";
import { ProviderPermits } from "../../../../../packages/runtime/src/sessions/provider-permits.ts";
import {
  retryingFetch,
  type RetryTarget,
  StreamStallError,
  type RetryGuards,
  type RetryClock,
  type TransientRetryPolicy,
} from "../../../../../packages/runtime/src/providers/_shared/transient-retry.ts";

const label = { providerId: "openai", selection: { model: "gpt-5" } };
const NO_STALL = { firstEventMs: 0, idleMs: 0 };
const guards: RetryGuards = { stall: () => NO_STALL, oversizeBytes: 0 };
const on = (fetcher: typeof fetch): RetryTarget => ({ ...label, fetcher });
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
    on(t.send),
    () => policy,
    guards,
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
    on(t.send),
    () => ({ maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 3000 }),
    guards,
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
    (await retryingFetch(on(short.send), () => policy, guards, fake)("https://p", { body: "x" }))
      .status,
  ).toBe(200);
  expect(waits).toEqual([7000]);

  const long = transport([limited("600")]);
  expect(
    (await retryingFetch(on(long.send), () => policy, guards, fake)("https://p", { body: "x" }))
      .status,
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
    const reply = await retryingFetch(
      on(t.send),
      () => policy,
      guards,
      fake,
    )("https://p", { body: "x" });
    expect(reply).toBe(first);
    expect(t.calls).toHaveLength(1);
  }
  const t = transport([new Error("certificate rejected")]);
  await expect(
    retryingFetch(on(t.send), () => policy, guards, fake)("https://p", { body: "x" }),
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
  const reply = await retryingFetch(
    on(t.send),
    () => policy,
    guards,
    fake,
  )("https://p", { body: "x" });
  await expect(reply.text()).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(t.calls).toHaveLength(1);
  expect(waits).toEqual([]);
});

it("sends once when retries are off, or when the body cannot be replayed", async () => {
  const { fake } = clock();
  const off = transport([reset()]);
  await expect(
    retryingFetch(
      on(off.send),
      () => ({ ...policy, maxAttempts: 0 }),
      guards,
      fake,
    )("https://p", { body: "x" }),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(off.calls).toHaveLength(1);

  const streamed = transport([reset()]);
  await expect(
    retryingFetch(
      on(streamed.send),
      () => policy,
      guards,
      fake,
    )("https://p", {
      method: "POST",
      body: new ReadableStream(),
      duplex: "half",
    }),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(streamed.calls).toHaveLength(1);
});

it("reads the policy for each request, so a changed setting applies to the next one", async () => {
  const { fake } = clock();
  let current = policy;
  const send = retryingFetch(
    on(transport([reset(), new Response("ok"), reset()]).send),
    () => current,
    guards,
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
    on(t.send),
    () => policy,
    guards,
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

it("does not send an oversized body again after a reset; a body within the limit is", async () => {
  const { fake } = clock();
  const big = "x".repeat(2000);
  const refused = transport([reset(), new Response("ok")]);
  await expect(
    retryingFetch(
      on(refused.send),
      () => policy,
      { ...guards, oversizeBytes: 1000 },
      fake,
    )("https://p", {
      method: "POST",
      body: big,
    }),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(refused.calls).toHaveLength(1);
  const fits = transport([reset(), new Response("ok")]);
  const reply = await retryingFetch(
    on(fits.send),
    () => policy,
    { ...guards, oversizeBytes: 3000 },
    fake,
  )("https://p", { method: "POST", body: big });
  expect(await reply.text()).toBe("ok");
  // 0 sets no limit.
  const unlimited = transport([reset(), new Response("ok")]);
  const sent = await retryingFetch(
    on(unlimited.send),
    () => policy,
    guards,
    fake,
  )("https://p", { method: "POST", body: "x".repeat(800_000) });
  expect(await sent.text()).toBe("ok");
});

it("does not send an 800 KB body again after a reset under the 700 KB limit", async () => {
  const t = transport([reset(), new Response("ok")]);
  await expect(
    retryingFetch(
      on(t.send),
      () => policy,
      { ...guards, oversizeBytes: 700_000 },
      clock().fake,
    )("https://p", { method: "POST", body: "x".repeat(800_000) }),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(t.calls).toHaveLength(1);
});

it("sends a large body again after a 503, whatever the limit", async () => {
  const { fake } = clock();
  const t = transport([new Response("busy", { status: 503 }), new Response("ok")]);
  const reply = await retryingFetch(
    on(t.send),
    () => policy,
    { ...guards, oversizeBytes: 700_000 },
    fake,
  )("https://p", { method: "POST", body: "x".repeat(800_000) });
  expect(await reply.text()).toBe("ok");
  expect(t.calls).toHaveLength(2);
});

it("a request waiting for a slot does not spend its first-event wait or a retry", async () => {
  const permits = new ProviderPermits(1);
  const { fake } = clock();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const starts: string[] = [];
  const send: typeof fetch = async (_input, init) => {
    const name = init?.body as string;
    starts.push(name);
    if (name !== "first") return new Response(name);
    // The first reply starts at once but holds its slot until its body ends.
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode(name));
          await held;
          controller.close();
        },
      }),
    );
  };
  const fetcher = permits.wrap(
    retryingFetch(
      on(send),
      () => policy,
      { ...guards, stall: () => ({ firstEventMs: 50, idleMs: 0 }) },
      fake,
    ),
  );
  const first = fetcher("https://p", { method: "POST", body: "first" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = fetcher("https://p", { method: "POST", body: "second" });
  // The second request queues for longer than the first-event wait.
  await new Promise((resolve) => setTimeout(resolve, 300));
  release();
  expect(await (await first).text()).toBe("first");
  expect(await (await second).text()).toBe("second");
  expect(starts).toEqual(["first", "second"]);
});

const sse = (chunks: string[]) => {
  const encoder = new TextEncoder();
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[index++];
        if (chunk === undefined) controller.close();
        else if (chunk === "stall") return new Promise<void>(() => undefined);
        else controller.enqueue(encoder.encode(chunk));
        return undefined;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
};
/** A transport that answers headers at once but whose body gives chunks per `script`. */
const stalling = (script: Response[]) => ({
  send: (() => {
    const reply = script.shift();
    if (reply === undefined) throw new Error("script ran out");
    return Promise.resolve(reply);
  }) satisfies typeof fetch,
  init: { method: "POST", body: "p" },
});

it("cancels a reply that never starts and sends the request again", async () => {
  vi.useFakeTimers();
  try {
    const { fake, waits } = clock();
    const t = stalling([sse(["stall"]), sse(["data: a\n\n"])]);
    const pending = retryingFetch(
      on(t.send),
      () => policy,
      { ...guards, stall: () => ({ firstEventMs: 5000, idleMs: 0 }) },
      fake,
    )("https://p", t.init);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await (await pending).text()).toBe("data: a\n\n");
    expect(waits).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("a first-event stall that outlasts the retries fails with a stall error", async () => {
  vi.useFakeTimers();
  try {
    const { fake } = clock();
    const t = stalling([sse(["stall"]), sse(["stall"])]);
    const pending = retryingFetch(
      on(t.send),
      () => ({ ...policy, maxAttempts: 1 }),
      { ...guards, stall: () => ({ firstEventMs: 1000, idleMs: 0 }) },
      fake,
    )("https://p", t.init);
    const failure = pending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(2000);
    const error = await failure;
    expect(error).toBeInstanceOf(StreamStallError);
    const message = (error as StreamStallError).message;
    expect(message).toContain("`openai`");
    expect(message).toContain("`gpt-5`");
    expect(message).toContain("providers.streamFirstEventTimeoutSeconds");
    expect(message).toContain("sent again");
  } finally {
    vi.useRealTimers();
  }
});

it("a stall mid-reply ends the stream with an error and sends nothing again", async () => {
  vi.useFakeTimers();
  try {
    const { fake } = clock();
    const t = stalling([sse(["data: a\n\n", "stall"])]);
    const send = vi.fn<typeof fetch>(t.send);
    const stalled: StreamStallError[] = [];
    const reply = await retryingFetch(
      on(send),
      () => policy,
      {
        ...guards,
        stall: () => ({ firstEventMs: 1000, idleMs: 3000 }),
        onStall: (error) => stalled.push(error),
      },
      fake,
    )("https://p", t.init);
    const reader = (reply.body as ReadableStream<Uint8Array>).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: a\n\n");
    const next = reader.read().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await next).toBeInstanceOf(StreamStallError);
    expect(stalled).toHaveLength(1);
    expect(stalled[0]?.started).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(stalled[0]?.message).toContain("3 seconds");
    for (const part of [
      "`openai`",
      "`gpt-5`",
      "providers.streamIdleTimeoutSeconds",
      "not sent again",
    ])
      expect(stalled[0]?.message).toContain(part);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["both stall limits are 0", NO_STALL],
  ["only the idle limit is 0", { firstEventMs: 1000, idleMs: 0 }],
])("waits for ever on a slow stream while %s", async (_name, stall) => {
  vi.useFakeTimers();
  try {
    const { fake } = clock();
    const t = stalling([sse(["data: a\n\n", "stall"])]);
    const reply = await retryingFetch(
      on(t.send),
      () => policy,
      { ...guards, stall: () => stall },
      fake,
    )("https://p", t.init);
    let settled = false;
    void reply
      .text()
      .catch(() => undefined)
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(settled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

/** Headers at once, then a JSON body that gives `chunks` and stalls after them. */
const json = (chunks: string[]) => {
  const encoder = new TextEncoder();
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[index++];
        if (chunk === undefined) return new Promise<void>(() => undefined);
        controller.enqueue(encoder.encode(chunk));
        return undefined;
      },
    }),
    { headers: { "content-type": "application/json" } },
  );
};

it("cancels a JSON body that stalls after its headers, and sends the request again", async () => {
  vi.useFakeTimers();
  try {
    const { fake } = clock();
    const t = stalling([json([]), json(['{"a":1}'])]);
    const send = vi.fn<typeof fetch>(t.send);
    const pending = retryingFetch(
      on(send),
      () => ({ ...policy, maxAttempts: 1 }),
      { ...guards, stall: () => ({ firstEventMs: 1000, idleMs: 0 }) },
      fake,
    )("https://p", t.init);
    await vi.advanceTimersByTimeAsync(1000);
    const reply = await pending;
    expect(send).toHaveBeenCalledTimes(2);
    const reader = (reply.body as ReadableStream<Uint8Array>).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"a":1}');
  } finally {
    vi.useRealTimers();
  }
});

it("a JSON body that never starts fails with a named stall error once retries are spent", async () => {
  vi.useFakeTimers();
  try {
    const { fake } = clock();
    const t = stalling([json([])]);
    const failure = retryingFetch(
      on(t.send),
      () => ({ ...policy, maxAttempts: 0 }),
      { ...guards, stall: () => ({ firstEventMs: 1000, idleMs: 0 }) },
      fake,
    )("https://p", t.init).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await failure).toBeInstanceOf(StreamStallError);
  } finally {
    vi.useRealTimers();
  }
});

it("does not cancel a finished reply when the first-event time passes later", async () => {
  vi.useFakeTimers();
  try {
    const { fake } = clock();
    let finish!: () => void;
    const send: typeof fetch = (_input, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("data: a\n\n"));
              finish = () => controller.close();
              // A real transport errors its body when the request is aborted.
              init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
            },
          }),
        ),
      );
    const reply = await retryingFetch(
      on(send),
      () => policy,
      { ...guards, stall: () => ({ firstEventMs: 1000, idleMs: 0 }) },
      fake,
    )("https://p", { method: "POST", body: "p" });
    await vi.advanceTimersByTimeAsync(5000);
    finish();
    expect(await reply.text()).toBe("data: a\n\n");
  } finally {
    vi.useRealTimers();
  }
});
