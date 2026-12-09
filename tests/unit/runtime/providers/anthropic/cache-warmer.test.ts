import { setImmediate } from "node:timers/promises";
import { afterEach, expect, test } from "vitest";
import {
  CacheWarmer,
  closeAllWarmers,
  warmDelayMs,
  warmSink,
  warmerFor,
  type WarmClock,
  type WarmRequest,
} from "../../../../../packages/runtime/src/providers/anthropic/cache-warmer.ts";
import { uploadScopes } from "../../../../../packages/runtime/src/providers/anthropic/image-files.ts";
import { withRequestTuning } from "../../../../../packages/runtime/src/providers/_shared/model-controls.ts";
import {
  parseRequestTuning,
  type CacheWarming,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { PrivateRuntimeProvider } from "../../../../../packages/runtime/src/service/application/types.ts";

const SHORT = 300_000;
const warming: CacheWarming = {
  strategy: "auto",
  compactPercent: 60,
  compactTokens: 150_000,
  maxIdleMinutes: 30,
};

/** A clock the test advances; due timers run in order, and their async work settles before the next. */
function fakeClock() {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  const clock: WarmClock = {
    now: () => now,
    setTimeout: (run, ms) => {
      timers.set(next, { at: now + ms, run });
      return next++;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
  };
  return {
    clock,
    pending: () => timers.size,
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= end)
          .toSorted((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
        for (let i = 0; i < 20; i++) await Promise.resolve();
        await setImmediate();
      }
      now = end;
    },
  };
}

/** A provider that answers like Anthropic's stream: `message_start` carries the usage, then more. */
function fakeProvider(usage: () => Record<string, number>) {
  const calls: { body: string; signal: AbortSignal | undefined }[] = [];
  const fetcher = (async (_input: unknown, init?: RequestInit) => {
    calls.push({ body: init?.body as string, signal: init?.signal ?? undefined });
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: usage() } })}\n\n`,
          ),
        );
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}

const request = (fetcher: typeof fetch, ttlMs = SHORT, window = 200_000): WarmRequest => ({
  fetcher,
  input: "https://fixture.invalid/v1/messages",
  init: { method: "POST", body: '{"model":"claude"}' },
  ttlMs,
  window,
});
const hit = (prompt = 1000) => ({ input_tokens: 10, cache_read_input_tokens: prompt - 10 });

afterEach(() => closeAllWarmers());

test("the ping fires after the delay once a turn ends, replaying the last request unchanged", async () => {
  const time = fakeClock();
  const provider = fakeProvider(() => hit());
  const warmer = new CacheWarmer(warming, {}, time.clock);
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();

  await time.advance(warmDelayMs(SHORT) - 1);
  expect(provider.calls).toHaveLength(0);
  await time.advance(1);
  expect(provider.calls.map((call) => call.body)).toEqual(['{"model":"claude"}']);
  expect(warmer.note()).toBe(
    "[SyPi note] Cache keep-alive sent 1 ping while idle (990 cached tokens read).\n",
  );
  expect(warmer.note()).toBe("");
});

test("a ping is never sent while a turn runs, and a new turn drops one that is in flight", async () => {
  const time = fakeClock();
  const provider = fakeProvider(() => hit());
  const warmer = new CacheWarmer(warming, {}, time.clock);
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(warmDelayMs(SHORT) - 1000);

  warmer.hold(); // the next turn starts just before the ping is due
  await time.advance(10 * 60_000);
  expect(provider.calls).toHaveLength(0);
  expect(time.pending()).toBe(0);

  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(warmDelayMs(SHORT));
  expect(provider.calls).toHaveLength(1);
});

test("nested turns keep it quiet until the last one ends", async () => {
  const time = fakeClock();
  const provider = fakeProvider(() => hit());
  const warmer = new CacheWarmer(warming, {}, time.clock);
  warmer.hold();
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(SHORT);
  expect(provider.calls).toHaveLength(0);
  warmer.release();
  await time.advance(SHORT);
  expect(provider.calls).toHaveLength(1);
});

test("pings repeat until the idle cap, then the cache is left to expire", async () => {
  const time = fakeClock();
  const provider = fakeProvider(() => hit());
  const warmer = new CacheWarmer({ ...warming, maxIdleMinutes: 10 }, {}, time.clock);
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(60 * 60_000);
  // 4.5 minutes apart: pings at 4.5 and 9 minutes; the third would land at 13.5.
  expect(provider.calls).toHaveLength(2);
  expect(time.pending()).toBe(0);
});

test("stopping (setting off or session closed) cancels the countdown and aborts a ping in flight", async () => {
  const time = fakeClock();
  const provider = fakeProvider(() => hit());
  const warmer = new CacheWarmer(warming, {}, time.clock);
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  warmer.stop("off");
  await time.advance(SHORT * 3);
  expect(provider.calls).toHaveLength(0);

  const held = warmerFor("s1", warming);
  held?.record(request(provider.fetcher));
  expect(warmerFor("s1", undefined)).toBeUndefined();
  held?.release();
  expect(time.pending()).toBe(0);
});

test("auto stops at the smaller of the window share and the token limit; keepalive never does", async () => {
  // 60% of 200k is 120k, below the 150k token limit: a 125k prompt stops it.
  for (const [strategy, prompt, pings] of [
    ["auto", 125_000, 1],
    ["auto", 100_000, 3],
    ["keepalive", 125_000, 3],
  ] as const) {
    const time = fakeClock();
    const provider = fakeProvider(() => hit(prompt));
    const warmer = new CacheWarmer({ ...warming, strategy }, {}, time.clock);
    warmer.hold();
    warmer.record(request(provider.fetcher));
    warmer.release();
    await time.advance(14 * 60_000);
    expect(provider.calls, `${strategy} ${prompt}`).toHaveLength(pings);
  }
  // The token limit wins when it is the smaller one.
  const time = fakeClock();
  const provider = fakeProvider(() => hit(60_000));
  const warmer = new CacheWarmer({ ...warming, compactTokens: 50_000 }, {}, time.clock);
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(14 * 60_000);
  expect(provider.calls).toHaveLength(1);
});

test("a ping that misses the cache or fails ends warming, and a new turn restarts it", async () => {
  const time = fakeClock();
  let reply = { input_tokens: 5000, cache_creation_input_tokens: 4000 } as Record<string, number>;
  const provider = fakeProvider(() => reply);
  const ends: (string | undefined)[] = [];
  const warmer = new CacheWarmer(warming, { end: (r) => ends.push(r.stopped) }, time.clock);
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(14 * 60_000);
  expect(ends).toEqual(["missed"]);

  reply = hit();
  warmer.hold();
  warmer.record(request(provider.fetcher));
  warmer.release();
  await time.advance(SHORT);
  expect(ends).toEqual(["missed", undefined]);

  const later = fakeClock();
  const broken = new CacheWarmer(warming, { end: (r) => ends.push(r.stopped) }, later.clock);
  broken.hold();
  broken.record(request(async () => new Response("no", { status: 529 })));
  broken.release();
  await later.advance(14 * 60_000);
  expect(ends.at(-1)).toBe("failed");
});

test("the tuned request reaches the warmer as sent, with cache markers and the retention lifetime", async () => {
  const time = fakeClock();
  const provider = fakeProvider(() => hit());
  uploadScopes.set(provider.fetcher, "account@1");
  const warmer = new CacheWarmer({ ...warming, maxIdleMinutes: 120 }, {}, time.clock);
  const tuned = withRequestTuning(
    {
      kind: "messages",
      selection: { model: "claude" },
      fetcher: provider.fetcher,
    } as unknown as PrivateRuntimeProvider,
    parseRequestTuning({ cacheRetention: "long" }),
  );
  warmer.hold();
  await warmSink.run(
    (sent) => warmer.record(sent),
    () =>
      tuned.fetcher("https://fixture.invalid/v1/messages", {
        body: '{"model":"claude","system":"x","messages":[]}',
      }),
  );
  warmer.release();
  expect(provider.calls).toHaveLength(1);
  await time.advance(warmDelayMs(3_600_000) - 1);
  expect(provider.calls).toHaveLength(1);
  await time.advance(1);
  expect(provider.calls).toHaveLength(2);
  expect(provider.calls[1]?.body).toBe(provider.calls[0]?.body);
  expect(provider.calls[1]?.body).toContain('"ttl":"1h"');
});

test("outside a turn's sink, and without the setting, the request is not recorded", async () => {
  const provider = fakeProvider(() => hit());
  uploadScopes.set(provider.fetcher, "account@1");
  const tuned = withRequestTuning(
    {
      kind: "messages",
      selection: { model: "claude" },
      fetcher: provider.fetcher,
    } as unknown as PrivateRuntimeProvider,
    parseRequestTuning({ cacheRetention: "short" }),
  );
  const seen: WarmRequest[] = [];
  await tuned.fetcher("https://fixture.invalid", { body: "{}" });
  const untuned = withRequestTuning(
    {
      kind: "messages",
      selection: { model: "claude" },
      fetcher: provider.fetcher,
    } as unknown as PrivateRuntimeProvider,
    parseRequestTuning({ openaiTier: "auto" }),
  );
  await warmSink.run(
    (sent) => seen.push(sent),
    () => untuned.fetcher("https://fixture.invalid", { body: "{}" }),
  );
  expect(seen).toHaveLength(0);
});

test("the settings round-trip through the tuning parser and reject nonsense", () => {
  expect(parseRequestTuning({ cacheRetention: "short", cacheWarming: warming })).toBeDefined();
  expect(parseRequestTuning({ cacheWarming: { ...warming, strategy: "compact" } })).toBeUndefined();
  expect(parseRequestTuning({ cacheWarming: { ...warming, maxIdleMinutes: 0 } })).toBeUndefined();
  expect(parseRequestTuning({ cacheWarming: { ...warming, extra: 1 } })).toBeUndefined();
});
