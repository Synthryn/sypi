import { expect, it } from "vitest";
import { fakeTimers } from "./testing.ts";
import { Wakes, type Wake } from "../../../../packages/runtime/src/wake/wakes.ts";

const wake = (at: number, text = "fire"): Wake => ({ at, command: "schedule", text });

function setup() {
  const clock = fakeTimers();
  const fired: [string, number][] = [];
  const wakes = new Wakes(clock.timers, (key, due) => fired.push([key, due.at]));
  return { clock, fired, wakes };
}

it("holds no timer while nothing is registered", () => {
  const { clock, wakes } = setup();
  expect(wakes.armed).toBe(false);
  expect(clock.pending).toBe(0);
  wakes.set("a", undefined);
  expect(clock.pending).toBe(0);
  wakes.set("a", wake(clock.now() + 5000));
  expect(clock.pending).toBe(1);
  wakes.set("a", undefined);
  expect(wakes.armed).toBe(false);
  expect(clock.pending).toBe(0);
});

it("waits with ONE timer for the earliest of many wakes, then for the next", () => {
  const { clock, fired, wakes } = setup();
  const start = clock.now();
  wakes.set("late", wake(start + 9000));
  wakes.set("soon", wake(start + 3000));
  wakes.set("mid", wake(start + 6000));
  expect(clock.pending).toBe(1);
  expect(clock.delays.at(-1)).toBe(3000);
  clock.advance(2999);
  expect(fired).toEqual([]);
  clock.advance(1);
  expect(fired).toEqual([["soon", start + 3000]]);
  expect(clock.pending).toBe(1);
  expect(clock.delays.at(-1)).toBe(3000);
  clock.advance(10_000);
  expect(fired.map(([key]) => key)).toEqual(["soon", "mid", "late"]);
  expect(clock.pending).toBe(0);
  expect(wakes.entries().size).toBe(0);
});

it("fires each wake once and leaves the timer alone when a wake is unchanged", () => {
  const { clock, fired, wakes } = setup();
  const at = clock.now() + 1000;
  wakes.set("a", wake(at));
  wakes.set("a", wake(at));
  wakes.set("a", wake(at));
  expect(clock.delays).toHaveLength(1);
  clock.advance(5000);
  clock.advance(5000);
  expect(fired).toHaveLength(1);
  wakes.set("a", wake(at, "changed"));
  expect(clock.delays).toHaveLength(2);
});

it("re-arms when an earlier wake arrives and when the earliest one goes away", () => {
  const { clock, wakes } = setup();
  const start = clock.now();
  wakes.set("a", wake(start + 8000));
  wakes.set("b", wake(start + 2000));
  expect(clock.delays).toEqual([8000, 2000]);
  expect(clock.pending).toBe(1);
  wakes.set("b", undefined);
  expect(clock.delays).toEqual([8000, 2000, 8000]);
  expect(clock.pending).toBe(1);
});

it("runs an overdue wake at once and lets the handler register the next wake", () => {
  const clock = fakeTimers();
  const fired: number[] = [];
  const wakes: Wakes = new Wakes(clock.timers, (key, due) => {
    fired.push(due.at);
    if (fired.length === 1) wakes.set(key, wake(clock.now() + 1000));
  });
  wakes.set("a", wake(clock.now() - 5000));
  expect(clock.delays).toEqual([0]);
  clock.advance(0);
  expect(fired).toHaveLength(1);
  expect(clock.pending).toBe(1);
  clock.advance(1000);
  expect(fired).toHaveLength(2);
  expect(clock.pending).toBe(0);
});

it("never asks the platform to wait longer than it can", () => {
  const { clock, fired, wakes } = setup();
  wakes.set("a", wake(clock.now() + 40 * 24 * 3_600_000));
  expect(clock.delays[0]).toBe(2_147_483_647);
  clock.advance(2_147_483_647);
  expect(fired).toEqual([]);
  expect(clock.pending).toBe(1);
  expect(clock.delays[1]).toBe(40 * 24 * 3_600_000 - 2_147_483_647);
});

it("drops every wake and the timer on dispose", () => {
  const { clock, wakes } = setup();
  wakes.set("a", wake(clock.now() + 1000));
  wakes.dispose();
  expect(clock.pending).toBe(0);
  expect(wakes.entries().size).toBe(0);
});
