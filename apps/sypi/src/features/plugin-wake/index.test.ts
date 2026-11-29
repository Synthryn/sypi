import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import { commandRecord, delivery, fakeViews } from "../plugin-views/testing.ts";
import type { FeatureContext } from "../feature.ts";
import { pluginWakeFeature, wakeOf } from "./index.ts";
import { fakeTimers } from "./testing.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const panel = (at: number | undefined, deliveryId: string, view = "scheduler") =>
  delivery({
    deliveryId,
    packageId: "scheduler",
    viewId: view,
    revision: deliveryId,
    root: {
      kind: "group",
      nodeId: "root",
      label: "Schedules",
      children: [
        { kind: "text", nodeId: "status", text: "2 schedules" },
        ...(at === undefined
          ? []
          : [{ kind: "text" as const, nodeId: `wake:${at}:schedule`, text: "fire" }]),
      ],
    },
  });

function setup(file?: string) {
  const clock = fakeTimers();
  const fake = fakeViews();
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  const stop = pluginWakeFeature({
    views: fake.views,
    timers: clock.timers,
    ...(file === undefined ? {} : { file }),
  }).install({} as FeatureContext);
  return { clock, fake, stop };
}

it("reads the wake a view asks for", () => {
  const root: PublicClientNode = {
    kind: "group",
    nodeId: "g",
    label: "g",
    children: [
      { kind: "text", nodeId: "a", text: "x" },
      {
        kind: "group",
        nodeId: "h",
        label: "h",
        children: [{ kind: "text", nodeId: "wake:1234:go-now", text: "arg" }],
      },
    ],
  };
  expect(wakeOf(root)).toEqual({ at: 1234, command: "go-now", text: "arg" });
  expect(wakeOf({ kind: "text", nodeId: "wake:12:Bad", text: "" })).toBeUndefined();
  expect(wakeOf({ kind: "text", nodeId: "wake:x:ok", text: "" })).toBeUndefined();
  expect(wakeOf({ kind: "text", nodeId: "wake:5:ok", text: "x".repeat(201) })).toBeUndefined();
  expect(wakeOf({ kind: "text", nodeId: "status", text: "" })).toBeUndefined();
});

it("keeps no timer until a package asks, then runs its command when the time comes", () => {
  const { clock, fake, stop } = setup();
  expect(clock.pending).toBe(0);
  fake.set({ deliveries: [panel(clock.now() + 60_000, "d1")] });
  expect(clock.pending).toBe(1);
  clock.advance(59_999);
  expect(fake.runs).toEqual([]);
  clock.advance(1);
  expect(fake.runs).toEqual([{ packageId: "scheduler", name: "schedule", text: "fire" }]);
  expect(clock.pending).toBe(0);
  stop();
});

it("does not run again for a publication it already ran for, but takes the next one", () => {
  const { clock, fake } = setup();
  const due = clock.now() + 1000;
  fake.set({ deliveries: [panel(due, "d1")] });
  clock.advance(1000);
  expect(fake.runs).toHaveLength(1);
  // Another change elsewhere re-reads the same, spent publication: no second run.
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  expect(clock.pending).toBe(0);
  // The command published again, and a second schedule is due at the same time.
  fake.set({ deliveries: [panel(due, "d2")] });
  expect(clock.pending).toBe(1);
  clock.advance(0);
  expect(fake.runs).toHaveLength(2);
  fake.set({ deliveries: [panel(clock.now() + 5000, "d3")] });
  expect(clock.pending).toBe(1);
  fake.set({ deliveries: [panel(undefined, "d4")] });
  expect(clock.pending).toBe(0);
});

it("waits per view, so another view of the package does not cancel a wake", () => {
  const { clock, fake } = setup();
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1"), panel(undefined, "d2", "status")] });
  expect(clock.pending).toBe(1);
  clock.advance(1000);
  expect(fake.runs).toHaveLength(1);
});

it("holds a due wake until the package offers its command", () => {
  const clock = fakeTimers();
  const fake = fakeViews();
  pluginWakeFeature({ views: fake.views, timers: clock.timers }).install({} as FeatureContext);
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  clock.advance(1000);
  expect(fake.runs).toEqual([]);
  expect(clock.pending).toBe(0);
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  expect(fake.runs).toEqual([{ packageId: "scheduler", name: "schedule", text: "fire" }]);
});

it("keeps wakes between runs of the client and runs an overdue one on start", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "state", "wakes.json");
  const first = setup(file);
  const at = first.clock.now() + 3_600_000;
  first.fake.set({ deliveries: [panel(at, "d1")] });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    [JSON.stringify(["scheduler", "scheduler"])]: { at, command: "schedule", text: "fire" },
  });
  first.stop();

  const second = setup(file);
  expect(second.clock.pending).toBe(1);
  expect(second.clock.delays[0]).toBe(3_600_000);
  second.clock.advance(3_600_000);
  expect(second.fake.runs).toHaveLength(1);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});

  writeFileSync(file, "{broken");
  expect(setup(file).clock.pending).toBe(0);
});
