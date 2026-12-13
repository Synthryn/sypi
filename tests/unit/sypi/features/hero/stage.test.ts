import { afterEach, describe, expect, it } from "vitest";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createAppStore, type AppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore, type Store } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { runStage } from "../../../../../apps/sypi/src/features/hero/stage.ts";
import {
  adoptSession,
  CONNECTING_SESSION,
  holdMessage,
} from "../../../../../apps/sypi/src/runtime/pending.ts";

/** A client frame by hand: `tick(ms)` moves the clock and runs the job that waited for a frame. */
function clock() {
  let at = 0;
  let job: (() => void) | undefined;
  return {
    now: () => at,
    frame: (run: () => void) => {
      job = run;
      return () => {
        if (job === run) job = undefined;
      };
    },
    waiting: () => job !== undefined,
    tick(ms: number) {
      at += ms;
      const run = job;
      job = undefined;
      run?.();
    },
  };
}

let seq = 0;
const message = (sessionId: string, id: string) => ({
  sessionId,
  seq: ++seq,
  type: "message.started" as const,
  messageId: id,
  role: "user" as const,
});

interface Rig {
  readonly app: AppStore;
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly time: ReturnType<typeof clock>;
  readonly progress: () => number | undefined;
  readonly set: (patch: Record<string, Record<string, unknown>>) => void;
  readonly stop: () => void;
}

function rig(settings: Record<string, Record<string, unknown>> = {}, session?: string): Rig {
  const app = createAppStore({ themeId: "synthryn", runtime: undefined });
  const client = createClientStore({ schedule: () => () => undefined });
  if (session !== undefined) client.switchSession(session);
  const config = createStore<SypiConfig>(testConfig(settings));
  const time = clock();
  const stop = runStage({ app, client, config, now: time.now, frame: time.frame });
  return {
    app,
    client,
    config,
    time,
    progress: () => app.get().stage?.progress,
    set: (patch) => config.set(testConfig({ ...settings, ...patch })),
    stop,
  };
}

/** A message arrives in `session`. */
function send(r: Rig, session: string, id = "u1"): void {
  r.client.push(message(session, id));
  r.client.flush();
  r.client.switchSession(session);
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});
const start = (settings?: Record<string, Record<string, unknown>>, session?: string): Rig => {
  const r = rig(settings, session);
  stops.push(r.stop);
  return r;
};

describe("the landing motion", () => {
  it("rests on the landing while the session is empty and schedules nothing", () => {
    const r = start({}, "s1");
    expect(r.progress()).toBe(0);
    expect(r.time.waiting()).toBe(false);
  });

  it("has no stage at all with the landing off", () => {
    const r = start({ hero: { enabled: false } }, "s1");
    expect(r.progress()).toBeUndefined();
  });

  it("moves to the conversation frame by frame, easing, and then lets go of the stage", () => {
    const r = start({ hero: { durationMs: 400, easing: "ease-in-out" } }, "s1");
    send(r, "s1");
    const seen: number[] = [];
    while (r.app.get().stage !== undefined) {
      expect(r.time.waiting()).toBe(true);
      r.time.tick(40);
      seen.push(r.progress() ?? 1);
    }
    expect(seen.length).toBe(10);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    // An ease-in-out starts slow and ends slow: the first step is far smaller than the middle one.
    expect(seen[0]).toBeLessThan(0.05);
    expect((seen[5] ?? 0) - (seen[4] ?? 0)).toBeGreaterThan(0.1);
    expect(r.time.waiting()).toBe(false);
  });

  it("follows the duration setting", () => {
    const slow = start({ hero: { durationMs: 1000 } }, "s1");
    send(slow, "s1");
    slow.time.tick(500);
    const half = slow.progress() ?? 1;
    const fast = start({ hero: { durationMs: 100 } }, "s1");
    send(fast, "s1");
    fast.time.tick(500);
    expect(half).toBeLessThan(1);
    expect(fast.progress()).toBeUndefined();
  });

  it("follows the easing setting", () => {
    const even = start({ hero: { durationMs: 400, easing: "even" } }, "s1");
    send(even, "s1");
    even.time.tick(100);
    expect(even.progress()).toBeCloseTo(0.25, 5);
    const slowStart = start({ hero: { durationMs: 400, easing: "ease-in" } }, "s1");
    send(slowStart, "s1");
    slowStart.time.tick(100);
    expect(slowStart.progress()).toBeLessThan(0.1);
  });

  it("switches at once when the transition is off", () => {
    const r = start({ hero: { transition: false } }, "s1");
    send(r, "s1");
    expect(r.progress()).toBeUndefined();
    expect(r.time.waiting()).toBe(false);
  });

  it("follows the motion length: 0 switches at once, 200 takes twice as long", () => {
    const off = start({ hero: { durationMs: 400 }, ui: { motionScale: 0 } }, "s1");
    send(off, "s1");
    expect(off.progress()).toBeUndefined();
    expect(off.time.waiting()).toBe(false);
    const slow = start(
      { hero: { durationMs: 400, easing: "even" }, ui: { motionScale: 200 } },
      "s1",
    );
    send(slow, "s1");
    slow.time.tick(400);
    expect(slow.progress()).toBeCloseTo(0.5, 5);
    slow.time.tick(400);
    expect(slow.progress()).toBeUndefined();
  });

  it("switches at once under reduced motion", () => {
    const r = start({ progress: { reduceMotion: true } }, "s1");
    send(r, "s1");
    expect(r.progress()).toBeUndefined();
  });

  it("does not move for a resumed session that arrives with its history", () => {
    const r = start();
    r.client.push(message("old", "a"), message("old", "b"), message("old", "c"));
    r.client.flush();
    r.client.switchSession("old");
    expect(r.progress()).toBeUndefined();
    expect(r.time.waiting()).toBe(false);
  });

  it("leaves the landing for a message sent while connecting and stays off it at the attach", () => {
    const r = start({ hero: { transition: false } }, CONNECTING_SESSION);
    expect(r.progress()).toBe(0);
    holdMessage(r.client, "hello");
    r.client.flush();
    expect(r.progress()).toBeUndefined();
    // The real session has not replayed the message yet when it takes over the screen.
    adoptSession(r.client, "real", []);
    r.client.flush();
    expect(r.progress()).toBeUndefined();
  });

  it("moves when the session is named by its first message", () => {
    const r = start();
    expect(r.progress()).toBe(0);
    send(r, "fresh");
    expect(r.time.waiting()).toBe(true);
  });

  it("returns to the landing for a new empty session, animated when asked", () => {
    const r = start({ hero: { durationMs: 200, easing: "even" } }, "s1");
    send(r, "s1");
    r.time.tick(400);
    expect(r.progress()).toBeUndefined();
    r.client.switchSession("s2");
    expect(r.time.waiting()).toBe(true);
    r.time.tick(100);
    expect(r.progress()).toBeCloseTo(0.5, 5);
    r.time.tick(200);
    expect(r.progress()).toBe(0);
  });

  it("returns at once when the reverse is off", () => {
    const r = start({ hero: { reverse: false } }, "s1");
    send(r, "s1");
    r.time.tick(1000);
    r.client.switchSession("s2");
    expect(r.progress()).toBe(0);
    expect(r.time.waiting()).toBe(false);
  });

  it("settles on the conversation when the landing is turned off mid-motion", () => {
    const r = start({}, "s1");
    send(r, "s1");
    r.time.tick(100);
    r.set({ hero: { enabled: false } });
    expect(r.progress()).toBeUndefined();
    expect(r.time.waiting()).toBe(false);
  });

  it("publishes the settings the shell lays the landing out with", () => {
    const r = start({ hero: { composerWidth: 60, belowShare: 20, below: "none" } }, "s1");
    expect(r.app.get().stage).toMatchObject({
      composerWidth: 60,
      belowShare: 20,
      below: false,
      artRows: 7,
    });
    r.set({ hero: { composerWidth: 90 } });
    expect(r.app.get().stage?.composerWidth).toBe(90);
  });

  it("does not republish an unchanged stage when the conversation streams", () => {
    const r = start({}, "s1");
    const before = r.app.get();
    r.client.push(message("other", "x"));
    r.client.flush();
    expect(r.app.get()).toBe(before);
  });
});
