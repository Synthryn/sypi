import { visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import {
  NotificationCenter,
  type NotificationCenterOptions,
  type NotificationLevel,
  type NotificationScheduler,
  type NotificationTimer,
} from "../src/modes/interactive/components/notification-center.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

interface ScheduledTask {
  readonly callback: () => void;
  readonly dueAt: number;
}

class FakeScheduler implements NotificationScheduler {
  private readonly tasks = new Map<NotificationTimer, ScheduledTask>();
  private time = 0;

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, delayMs: number): NotificationTimer {
    const timer: NotificationTimer = { cancel: () => this.tasks.delete(timer) };
    this.tasks.set(timer, { callback, dueAt: this.time + delayMs });
    return timer;
  }

  clearTimeout(timer: NotificationTimer): void {
    timer.cancel();
  }

  advanceBy(ms: number): void {
    const target = this.time + ms;
    while (true) {
      let next: { readonly timer: NotificationTimer; readonly task: ScheduledTask } | undefined;
      for (const [timer, task] of this.tasks) {
        if (task.dueAt > target || (next !== undefined && task.dueAt >= next.task.dueAt)) {
          continue;
        }
        next = { timer, task };
      }
      if (next === undefined) break;
      this.time = next.task.dueAt;
      this.tasks.delete(next.timer);
      next.task.callback();
    }
    this.time = target;
  }

  pendingDelays(): number[] {
    return [...this.tasks.values()]
      .map((task) => task.dueAt - this.time)
      .toSorted((left, right) => left - right);
  }
}

function setup(options: Omit<NotificationCenterOptions, "scheduler"> = {}): {
  readonly center: NotificationCenter;
  readonly scheduler: FakeScheduler;
  readonly renderRequests: () => number;
} {
  const scheduler = new FakeScheduler();
  let requests = 0;
  const center = new NotificationCenter(
    {
      requestRender: () => {
        requests += 1;
      },
    },
    { scheduler, ...options },
  );
  return { center, scheduler, renderRequests: () => requests };
}

function renderOnlyLine(center: NotificationCenter, width = 80): string {
  const lines = center.render(width);
  expect(lines).toHaveLength(1);
  const line = lines[0];
  if (line === undefined) throw new Error("notification did not render a line");
  return line;
}

describe("NotificationCenter", () => {
  beforeAll(() => {
    initTheme("dark", false);
  });

  it("renders one sanitized, labeled line for every severity without accepting input", () => {
    const levels: readonly NotificationLevel[] = ["info", "warning", "error"];

    for (const level of levels) {
      const { center } = setup();
      center.publish(level, "\x1b[31m  disk\n\tfull\u0007\u202e  \x1b[0m");

      const line = renderOnlyLine(center);
      expect(stripAnsi(line).trim()).toBe(`[${level}] disk full`);
      expect(line).not.toContain("\u0007");
      expect(line).not.toContain("\u202e");
      expect("handleInput" in center).toBe(false);
      expect("focused" in center).toBe(false);
      center.dispose();
    }
  });

  it("never renders more than one line or exceeds the available width", () => {
    const { center } = setup();
    center.publish("warning", "메모리 pressure ".repeat(20));

    for (const width of [1, 7, 20, 80]) {
      const lines = center.render(width);
      expect(lines).toHaveLength(1);
      const line = lines[0];
      if (line === undefined) throw new Error("notification did not render a line");
      expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
    center.dispose();
  });

  it("uses the default severity durations and dismisses only the visible notice", () => {
    const { center, scheduler, renderRequests } = setup();

    center.publish("info", "indexed");
    expect(scheduler.pendingDelays()).toEqual([3000]);
    center.publish("warning", "slow response");
    expect(scheduler.pendingDelays()).toEqual([5000]);
    center.publish("error", "request failed");
    expect(scheduler.pendingDelays()).toEqual([8000]);

    scheduler.advanceBy(7999);
    expect(stripAnsi(renderOnlyLine(center))).toContain("request failed");
    scheduler.advanceBy(1);
    expect(center.render(80)).toEqual([]);
    expect(renderRequests()).toBe(4);
    expect(center.snapshot()).toHaveLength(3);
  });

  it("deduplicates consecutive identical notices and restarts their timer", () => {
    const { center, scheduler, renderRequests } = setup();

    center.publish("info", "retrying");
    scheduler.advanceBy(2999);
    center.publish("info", "retrying");

    expect(stripAnsi(renderOnlyLine(center)).trim()).toBe("[info] x2 retrying");
    expect(center.snapshot()).toEqual([
      { level: "info", message: "retrying", timestamp: 2999, count: 2 },
    ]);
    expect(scheduler.pendingDelays()).toEqual([3000]);

    scheduler.advanceBy(1);
    expect(center.render(80)).toHaveLength(1);
    scheduler.advanceBy(2999);
    expect(center.render(80)).toEqual([]);
    expect(renderRequests()).toBe(3);
  });

  it("keeps original messages in bounded history after dismissal", () => {
    const { center, scheduler } = setup({ historyLimit: 2 });
    const original = "  second\nline  ";

    center.publish("info", "first");
    scheduler.advanceBy(1);
    center.publish("warning", original);
    scheduler.advanceBy(1);
    center.publish("error", "third");
    scheduler.advanceBy(8000);

    expect(center.render(80)).toEqual([]);
    expect(center.snapshot()).toEqual([
      { level: "warning", message: original, timestamp: 1, count: 1 },
      { level: "error", message: "third", timestamp: 2, count: 1 },
    ]);
  });

  it("bounds default history at one hundred entries", () => {
    const { center } = setup();
    for (let index = 0; index < 105; index += 1) {
      center.publish("info", `message ${index}`);
    }

    const snapshot = center.snapshot();
    expect(snapshot).toHaveLength(100);
    expect(snapshot[0]?.message).toBe("message 5");
    expect(snapshot[99]?.message).toBe("message 104");
    center.dispose();
  });

  it("does not repaint when a replacement has identical visible content", () => {
    const { center, scheduler, renderRequests } = setup();

    center.publish("info", "line\nbreak");
    center.publish("info", "line break");

    expect(renderRequests()).toBe(1);
    expect(center.snapshot()).toHaveLength(2);
    expect(scheduler.pendingDelays()).toEqual([3000]);
    scheduler.advanceBy(3000);
    expect(renderRequests()).toBe(2);
  });

  it("clears visible state, history, and pending dismissal idempotently", () => {
    const { center, scheduler, renderRequests } = setup();
    center.publish("error", "failed");

    center.clear();
    center.clear();
    scheduler.advanceBy(8000);

    expect(center.render(80)).toEqual([]);
    expect(center.snapshot()).toEqual([]);
    expect(scheduler.pendingDelays()).toEqual([]);
    expect(renderRequests()).toBe(2);
  });

  it("clears dismissed history without requesting a redundant render", () => {
    const { center, scheduler, renderRequests } = setup();
    center.publish("info", "done");
    scheduler.advanceBy(3000);

    center.clear();

    expect(center.snapshot()).toEqual([]);
    expect(renderRequests()).toBe(2);
  });

  it("disposes timers without a late render and retains the history snapshot", () => {
    const { center, scheduler, renderRequests } = setup();
    center.publish("warning", "waiting");
    const snapshot = center.snapshot();

    center.dispose();
    center.dispose();
    scheduler.advanceBy(5000);
    center.publish("error", "ignored after dispose");

    expect(center.render(80)).toEqual([]);
    expect(center.snapshot()).toEqual(snapshot);
    expect(scheduler.pendingDelays()).toEqual([]);
    expect(renderRequests()).toBe(1);
  });
});
