import { describe, expect, it } from "vitest";
import { CountdownTimer } from "../src/modes/interactive/components/countdown-timer.ts";
import {
  MotionRuntime,
  RETRY_COUNTDOWN_MOTION,
  STATUS_MOTION,
  type MotionScheduler,
} from "../src/modes/interactive/motion-runtime.ts";

type Timer = ReturnType<typeof setTimeout>;
type ScheduledTask = { callback: () => void; delayMs: number };

class FakeScheduler implements MotionScheduler {
  private readonly intervals = new Map<Timer, ScheduledTask>();
  private readonly timeouts = new Map<Timer, ScheduledTask>();
  private time = 0;

  setInterval(callback: () => void, delayMs: number): Timer {
    const timer = {} as Timer;
    this.intervals.set(timer, { callback, delayMs });
    return timer;
  }

  clearInterval(timer: Timer): void {
    this.intervals.delete(timer);
  }

  setTimeout(callback: () => void, delayMs: number): Timer {
    const timer = {} as Timer;
    this.timeouts.set(timer, { callback, delayMs });
    return timer;
  }

  clearTimeout(timer: Timer): void {
    this.timeouts.delete(timer);
  }

  now(): number {
    return this.time;
  }

  advance(ms: number): void {
    this.time += ms;
    for (const task of this.intervals.values()) task.callback();
    for (const [timer, task] of this.timeouts) {
      if (task.delayMs <= ms) {
        this.timeouts.delete(timer);
        task.callback();
      }
    }
  }

  get intervalCount(): number {
    return this.intervals.size;
  }

  get timeoutCount(): number {
    return this.timeouts.size;
  }

  intervalDelay(): number | undefined {
    return this.intervals.values().next().value?.delayMs;
  }
}

describe("interactive motion runtime", () => {
  it("drops visual timers under none but retains retry expiry", () => {
    const scheduler = new FakeScheduler();
    const runtime = new MotionRuntime("none", scheduler);
    const ticks: number[] = [];
    let expired = 0;
    const countdown = new CountdownTimer(
      1000,
      undefined,
      (seconds) => ticks.push(seconds),
      () => expired++,
      runtime,
      RETRY_COUNTDOWN_MOTION,
    );

    expect(scheduler.intervalCount).toBe(0);
    expect(scheduler.timeoutCount).toBe(1);
    expect(ticks).toEqual([1]);
    scheduler.advance(1000);
    expect(expired).toBe(1);
    countdown.dispose();
    expect(scheduler.timeoutCount).toBe(0);
  });

  it("slows essential repaint cadence when reduced and stops each lease idempotently", () => {
    const scheduler = new FakeScheduler();
    const runtime = new MotionRuntime("reduced", scheduler);
    let repaints = 0;
    const lease = runtime.repeat(STATUS_MOTION, () => repaints++);

    expect(scheduler.intervalDelay()).toBe(STATUS_MOTION.periodMs * 4);
    scheduler.advance(STATUS_MOTION.periodMs * 4);
    expect(repaints).toBe(1);
    lease.stop();
    lease.stop();
    scheduler.advance(STATUS_MOTION.periodMs * 4);
    expect(repaints).toBe(1);
  });

  it("cancels countdown repaint and expiry without late renders", () => {
    const scheduler = new FakeScheduler();
    const runtime = new MotionRuntime("full", scheduler);
    let renders = 0;
    let expired = 0;
    const tui = { requestRender: () => renders++ };
    const countdown = new CountdownTimer(
      2000,
      tui,
      () => {},
      () => expired++,
      runtime,
      RETRY_COUNTDOWN_MOTION,
    );

    countdown.dispose();
    countdown.dispose();
    scheduler.advance(2000);
    expect(renders).toBe(0);
    expect(expired).toBe(0);
    expect(scheduler.intervalCount).toBe(0);
    expect(scheduler.timeoutCount).toBe(0);
  });
});
