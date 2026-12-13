import { setImmediate } from "node:timers/promises";
import { afterEach, expect, test } from "vitest";
import {
  ACTIVITY_WINDOW_MS,
  CACHE_KEEPALIVE_BETA,
  CACHE_TOUCH_ENDPOINT,
  COOLDOWN_MS,
  CacheKeepalive,
  TOUCH_INTERVAL_MS,
  closeAllKeepalives,
  keepaliveHeld,
  keepaliveObserve,
  keepaliveRequest,
  keepaliveScope,
  type KeepaliveClock,
  type Touch,
} from "../../../../../packages/runtime/src/providers/anthropic/cache-keepalive.ts";
import {
  closeAllWarmers,
  keepaliveRun,
  warmDelayMs,
  warmerFor,
  type KeepaliveHost,
  type WarmRequest,
} from "../../../../../packages/runtime/src/providers/anthropic/cache-warmer.ts";
import type { CacheWarming } from "../../../../../packages/protocol/src/model-controls.ts";

const LONG = '{"messages":[{"cache_control":{"type":"ephemeral","ttl":"1h"}}]}';
const SHORT_BODY = '{"messages":[{"cache_control":{"type":"ephemeral","ttl":"5m"}}]}';

/** A clock the test advances; due timers run in order and their async work settles before the next. */
function fakeClock() {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  const clock: KeepaliveClock = {
    now: () => now,
    setTimeout: (run, ms) => {
      timers.set(next, { at: now + ms, run });
      return next++;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
  };
  return {
    clock,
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

/** A touch that answers the given statuses in order (the last repeats); a number below 0 throws. */
function touches(...statuses: number[]) {
  const ids: string[] = [];
  const touch: Touch = async (id) => {
    ids.push(id);
    const status = statuses[Math.min(ids.length, statuses.length) - 1] ?? 0;
    if (status < 0) throw new Error("network down");
    return status;
  };
  return { ids, touch };
}

const armed = (open: () => boolean, time: ReturnType<typeof fakeClock>, touch: Touch) => {
  const keepalive = new CacheKeepalive(open, time.clock);
  keepalive.arm("req_1", touch);
  return keepalive;
};

afterEach(() => {
  closeAllKeepalives();
  closeAllWarmers();
});

test("only a 1h-cache request in a keepalive scope advertises the beta, appended to the plan's own", () => {
  const keepalive = new CacheKeepalive(() => true, fakeClock().clock);
  keepaliveScope.run(keepalive, () => {
    const long = new Headers({ "anthropic-beta": "plan-beta" });
    expect(keepaliveRequest(long, LONG, false)).toBe(true);
    expect(long.get("anthropic-beta")).toBe(`plan-beta,${CACHE_KEEPALIVE_BETA}`);

    const short = new Headers({ "anthropic-beta": "plan-beta" });
    expect(keepaliveRequest(short, SHORT_BODY, false)).toBe(false);
    expect(short.get("anthropic-beta")).toBe("plan-beta");
  });
});

test("a touch carries the beta itself but is not itself armed", () => {
  const touch = new Headers();
  expect(keepaliveRequest(touch, "{}", true)).toBe(false);
  expect(touch.get("anthropic-beta")).toBe(CACHE_KEEPALIVE_BETA);
});

test("with keepalive off a request is left byte for byte as it was, and running stops open touches", () => {
  const host: KeepaliveHost = { closing: false, clientActivity: new Map(), requestTuning: {} };
  let seen: unknown = "unset";
  keepaliveRun(host, "s1", undefined, () => {
    seen = keepaliveScope.getStore();
    const headers = new Headers({ "anthropic-beta": "plan-beta" });
    expect(keepaliveRequest(headers, LONG, false)).toBe(false);
    expect([...headers]).toEqual([["anthropic-beta", "plan-beta"]]);
  });
  expect(seen).toBeUndefined();

  const on: KeepaliveHost = { ...host, requestTuning: { cacheKeepalive: true } };
  keepaliveRun(on, "s1", undefined, () => {
    expect(keepaliveScope.getStore()).toBeDefined();
    keepaliveObserve(
      new Headers({ "request-id": "r1", "anthropic-cache-keepalive": "active" }),
      async () => new Response(null, { status: 200 }),
    );
  });
  expect(keepaliveHeld("s1")).toBe(true);
  keepaliveRun(host, "s1", undefined, () => undefined);
  expect(keepaliveHeld("s1")).toBe(false);
});

test("a reply arms renewal only when the server says it holds a record, and touch posts its request id", async () => {
  const time = fakeClock();
  const sent: { url: string; init: RequestInit }[] = [];
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  const keepalive = new CacheKeepalive(() => true, time.clock);
  keepaliveScope.run(keepalive, () => {
    keepaliveObserve(new Headers({ "request-id": "r0" }), send);
    keepaliveObserve(
      new Headers({ "anthropic-cache-keepalive": "inactive", "request-id": "r0" }),
      send,
    );
  });
  expect(keepalive.held()).toBe(false);

  keepaliveScope.run(keepalive, () =>
    keepaliveObserve(
      new Headers({ "request-id": "req_9", "anthropic-cache-keepalive": "active" }),
      send,
    ),
  );
  await time.advance(TOUCH_INTERVAL_MS);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.url).toBe(CACHE_TOUCH_ENDPOINT);
  expect(sent[0]?.init.method).toBe("POST");
  expect(sent[0]?.init.body).toBe('{"request_id":"req_9"}');
});

test("touches come every 30 seconds while the session is open, and stop when it closes", async () => {
  const time = fakeClock();
  const calls = touches(200);
  let open = true;
  const keepalive = armed(() => open, time, calls.touch);
  await time.advance(TOUCH_INTERVAL_MS * 3);
  expect(calls.ids).toEqual(["req_1", "req_1", "req_1"]);

  open = false;
  await time.advance(TOUCH_INTERVAL_MS * 4);
  expect(calls.ids).toHaveLength(3);
  expect(keepalive.held()).toBe(false);
});

test("the session counts as open only while the service runs and a client shows it", async () => {
  const time = fakeClock();
  const calls = touches(200);
  const activity = new Map<string, { sessionId: string | undefined }>([
    ["c1", { sessionId: "s1" }],
  ]);
  const host: KeepaliveHost = {
    closing: false,
    clientActivity: activity,
    requestTuning: { cacheKeepalive: true },
  };
  keepaliveRun(
    host,
    "s1",
    undefined,
    () =>
      keepaliveObserve(
        new Headers({ "request-id": "r1", "anthropic-cache-keepalive": "active" }),
        async () => {
          calls.ids.push("touch");
          return new Response(null, { status: 200 });
        },
      ),
    time.clock,
  );
  await time.advance(TOUCH_INTERVAL_MS);
  expect(calls.ids).toHaveLength(1);

  activity.set("c1", { sessionId: "other" });
  await time.advance(TOUCH_INTERVAL_MS * 2);
  expect(calls.ids).toHaveLength(1);
  expect(keepaliveHeld("s1")).toBe(false);
});

test("a closing service sends no touch even with a client attached", async () => {
  const time = fakeClock();
  const calls: string[] = [];
  const host: KeepaliveHost = {
    closing: false,
    clientActivity: new Map([["c1", { sessionId: "s1" }]]),
    requestTuning: { cacheKeepalive: true },
  };
  keepaliveRun(
    host,
    "s1",
    undefined,
    () =>
      keepaliveObserve(
        new Headers({ "request-id": "r1", "anthropic-cache-keepalive": "active" }),
        (async (url: string) => {
          calls.push(url);
          return new Response(null, { status: 200 });
        }) as unknown as typeof fetch,
      ),
    time.clock,
  );
  (host as { closing: boolean }).closing = true;
  await time.advance(TOUCH_INTERVAL_MS * 3);
  expect(calls).toEqual([]);
});

test("touches stop ten minutes after the session's last request, and a new request extends them", async () => {
  const time = fakeClock();
  const calls = touches(200);
  const keepalive = armed(() => true, time, calls.touch);
  await time.advance(ACTIVITY_WINDOW_MS);
  expect(calls.ids).toHaveLength(ACTIVITY_WINDOW_MS / TOUCH_INTERVAL_MS);
  await time.advance(TOUCH_INTERVAL_MS * 4);
  expect(calls.ids).toHaveLength(ACTIVITY_WINDOW_MS / TOUCH_INTERVAL_MS);
  expect(keepalive.held()).toBe(false);

  const later = touches(200);
  const extended = armed(() => true, time, later.touch);
  await time.advance(ACTIVITY_WINDOW_MS / 2);
  extended.note(); // a request five minutes in
  await time.advance(ACTIVITY_WINDOW_MS);
  expect(later.ids.length).toBeGreaterThan(ACTIVITY_WINDOW_MS / TOUCH_INTERVAL_MS);
});

test.each([400, 403])(
  "a %i answer to a touch stops touching and holds the beta back for an hour",
  async (status) => {
    const time = fakeClock();
    const calls = touches(status);
    const keepalive = armed(() => true, time, calls.touch);
    await time.advance(TOUCH_INTERVAL_MS * 10);
    expect(calls.ids).toHaveLength(1);
    expect(keepalive.available()).toBe(false);
    expect(keepalive.held()).toBe(false);

    await time.advance(COOLDOWN_MS - TOUCH_INTERVAL_MS * 9 - 1); // the refusal came at 30 s
    expect(keepalive.available()).toBe(false);
    await time.advance(1);
    expect(keepalive.available()).toBe(true);
  },
);

test("a status through keepaliveObserve reaches the keepalive: 403 cools down, 200 does not", async () => {
  for (const [status, cooled] of [
    [403, true],
    [200, false],
  ] as const) {
    const time = fakeClock();
    const keepalive = new CacheKeepalive(() => true, time.clock);
    keepaliveScope.run(keepalive, () =>
      keepaliveObserve(
        new Headers({ "request-id": "r1", "anthropic-cache-keepalive": "active" }),
        async () => new Response(null, { status }),
      ),
    );
    await time.advance(TOUCH_INTERVAL_MS);
    expect(keepalive.available()).toBe(!cooled);
  }
});

test("three failures in a row stop touching for an hour; a success in between resets the count", async () => {
  const time = fakeClock();
  const calls = touches(500, -1, 429);
  const keepalive = armed(() => true, time, calls.touch);
  await time.advance(TOUCH_INTERVAL_MS * 10);
  expect(calls.ids).toHaveLength(3);
  expect(keepalive.available()).toBe(false);

  const mixed = touches(500, 500, 200, 500, 500, 200);
  const steady = armed(() => true, time, mixed.touch);
  await time.advance(TOUCH_INTERVAL_MS * 6);
  expect(mixed.ids).toHaveLength(6);
  expect(steady.available()).toBe(true);
});

test("a failed touch is not retried before the next 30 second interval", async () => {
  const time = fakeClock();
  const calls = touches(500, 200);
  armed(() => true, time, calls.touch);
  await time.advance(TOUCH_INTERVAL_MS);
  expect(calls.ids).toHaveLength(1);
  await time.advance(TOUCH_INTERVAL_MS - 1);
  expect(calls.ids).toHaveLength(1);
  await time.advance(1);
  expect(calls.ids).toHaveLength(2);
});

const warming: CacheWarming = {
  strategy: "auto",
  compactPercent: 60,
  compactTokens: 150_000,
  maxIdleMinutes: 60,
};
const SHORT_TTL = 300_000;

test("the paid ping warmer stands down while touches hold the cache, and resumes when they stop", async () => {
  const time = fakeClock();
  const pings: string[] = [];
  const fetcher = (async (_input: unknown, init?: RequestInit) => {
    pings.push(init?.body as string);
    const event = { type: "message_start", message: { usage: { cache_read_input_tokens: 9 } } };
    return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 });
  }) as typeof fetch;
  const warmer = warmerFor("s1", warming, undefined, time.clock);
  const request: WarmRequest = {
    fetcher,
    input: "https://fixture.invalid/v1/messages",
    init: { method: "POST", body: LONG },
    ttlMs: SHORT_TTL,
    window: 200_000,
  };
  warmer?.record(request);
  const host: KeepaliveHost = {
    closing: false,
    clientActivity: new Map([["c1", { sessionId: "s1" }]]),
    requestTuning: { cacheKeepalive: true },
  };
  keepaliveRun(
    host,
    "s1",
    warmer,
    () =>
      keepaliveObserve(
        new Headers({ "request-id": "r1", "anthropic-cache-keepalive": "active" }),
        async () => new Response(null, { status: 200 }),
      ),
    time.clock,
  );
  warmer?.release();

  await time.advance(warmDelayMs(SHORT_TTL) * 2);
  expect(pings).toEqual([]); // two ping slots passed, both left to the touches

  await time.advance(ACTIVITY_WINDOW_MS); // touches lapse with the activity window
  expect(keepaliveHeld("s1")).toBe(false);
  expect(pings.length).toBeGreaterThan(0);
});

test("a session that moves accounts renews the record on the account that sent its latest request", async () => {
  const time = fakeClock();
  const keepalive = new CacheKeepalive(() => true, time.clock);
  const calls: string[] = [];
  const touchOn =
    (account: string): Touch =>
    async (id) => {
      calls.push(`${account}:${id}`);
      return 200;
    };
  keepalive.arm("r1", touchOn("a"));
  await time.advance(TOUCH_INTERVAL_MS);
  keepalive.arm("r2", touchOn("b"));
  await time.advance(TOUCH_INTERVAL_MS);
  expect(calls).toEqual(["a:r1", "b:r2"]);
  keepalive.stop();
});
