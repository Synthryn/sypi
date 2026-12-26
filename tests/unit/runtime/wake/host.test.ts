import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type {
  ContributionDelivery,
  ContributionRecord,
} from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PublicClientNode } from "../../../../packages/protocol/src/public-session-nodes.ts";
import {
  LATE_AFTER_MS,
  startWakeHost,
  wakeOf,
  type WakeViews,
} from "../../../../packages/runtime/src/wake/host.ts";
import { fakeTimers } from "./testing.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const asides = (file: string): string[] =>
  readdirSync(dirname(file))
    .filter((name) => name.startsWith(`${basename(file)}.bad-`))
    .map((name) => join(dirname(file), name));

type Delivery = { readonly deliveryId: string; readonly delivery: ContributionDelivery };

const commandRecord = (packageId: string, name: string, origin = "catalog"): ContributionRecord =>
  ({
    state: "eligible",
    key: { generation: "g" },
    package: { id: packageId, origin },
    descriptor: { kind: "command", name },
  }) as unknown as ContributionRecord;

const delivery = (input: {
  deliveryId: string;
  packageId: string;
  viewId: string;
  root: PublicClientNode;
}): Delivery => ({
  deliveryId: input.deliveryId,
  delivery: {
    kind: "panel",
    view: {
      scope: {
        pluginId: input.packageId,
        pluginGeneration: "g",
        viewId: input.viewId,
      },
      root: input.root,
    },
  } as unknown as ContributionDelivery,
});

/** Plugin views held in this process: the test decides what is published and sees what runs. */
function fakeViews() {
  let records: readonly ContributionRecord[] = [];
  let deliveries: readonly Delivery[] = [];
  const listeners = new Set<() => void>();
  const runs: { packageId: string; name: string; text: string }[] = [];
  const expected: { profileId: string; origin: string }[] = [];
  let profile = "a";
  const views: WakeViews = {
    profileId: () => profile,
    records: () => records,
    deliveries: () => deliveries,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    run(packageId, name, text, wake) {
      runs.push({ packageId, name, text });
      expected.push({ ...wake });
      return Promise.resolve();
    },
  };
  return {
    views,
    runs,
    expected,
    setProfile(next: string) {
      profile = next;
    },
    set(next: { records?: readonly ContributionRecord[]; deliveries?: readonly Delivery[] }) {
      records = next.records ?? records;
      deliveries = next.deliveries ?? deliveries;
      for (const listener of listeners) listener();
    },
  };
}

const panel = (at: number | undefined, deliveryId: string, view = "scheduler") =>
  delivery({
    deliveryId,
    packageId: "scheduler",
    viewId: view,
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

function setup(file?: string, onLate?: (packageId: string, command: string, at: number) => void) {
  const clock = fakeTimers();
  const fake = fakeViews();
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  const stop = startWakeHost({
    views: fake.views,
    timers: clock.timers,
    ...(file === undefined ? {} : { file }),
    ...(onLate === undefined ? {} : { onLate }),
  });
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

it("asks to run a wake only in the profile and origin that registered it", () => {
  const { clock, fake } = setup();
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  clock.advance(1000);
  expect(fake.expected).toEqual([{ profileId: "a", origin: "catalog" }]);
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
  // The command published again, and a second schedule is due at the same time: it waits out the gap.
  fake.set({ deliveries: [panel(due, "d2")] });
  expect(clock.pending).toBe(1);
  clock.advance(4999);
  expect(fake.runs).toHaveLength(1);
  clock.advance(1);
  expect(fake.runs).toHaveLength(2);
  fake.set({ deliveries: [panel(clock.now() + 9000, "d3")] });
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
  startWakeHost({ views: fake.views, timers: clock.timers });
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  clock.advance(1000);
  expect(fake.runs).toEqual([]);
  expect(clock.pending).toBe(0);
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  expect(fake.runs).toEqual([{ packageId: "scheduler", name: "schedule", text: "fire" }]);
});

it("keeps wakes between runs of the runtime and runs an overdue one on start", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "state", "wakes.json");
  const first = setup(file);
  const at = first.clock.now() + 3_600_000;
  first.fake.set({ deliveries: [panel(at, "d1")] });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    [JSON.stringify(["a", "scheduler", "scheduler", "catalog"])]: {
      at,
      command: "schedule",
      text: "fire",
    },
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

it("runs a wake that came due while the runtime was down once, and reports it late", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "wakes.json");
  const clock = fakeTimers();
  const due = clock.now() - LATE_AFTER_MS - 1;
  const key = JSON.stringify(["a", "scheduler", "scheduler", "catalog"]);
  writeFileSync(file, JSON.stringify({ [key]: { at: due, command: "schedule", text: "fire" } }));
  const late: [string, string, number][] = [];
  const first = setup(file, (packageId, command, at) => late.push([packageId, command, at]));
  expect(first.clock.pending).toBe(1);
  first.clock.advance(0);
  expect(first.fake.runs).toEqual([{ packageId: "scheduler", name: "schedule", text: "fire" }]);
  expect(late).toEqual([["scheduler", "schedule", due]]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  first.stop();

  const again = setup(file, (packageId, command, at) => late.push([packageId, command, at]));
  expect(again.clock.pending).toBe(0);
  expect(again.fake.runs).toEqual([]);
  expect(late).toHaveLength(1);
});

it("does not call a wake that fires on time late", () => {
  const late: number[] = [];
  const { clock, fake } = setup(undefined, (_p, _c, at) => late.push(at));
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  clock.advance(1000);
  expect(fake.runs).toHaveLength(1);
  expect(late).toEqual([]);
});

it("fires a wake once when its package becomes ready 30 s after start", () => {
  const clock = fakeTimers();
  const fake = fakeViews();
  const held: string[] = [];
  startWakeHost({
    views: fake.views,
    timers: clock.timers,
    onHeld: (_package, _command, reason) => held.push(reason),
  });
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  clock.advance(30_000);
  expect(fake.runs).toEqual([]);
  expect(held).toHaveLength(1);
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  expect(fake.runs).toEqual([{ packageId: "scheduler", name: "schedule", text: "fire" }]);
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  expect(fake.runs).toHaveLength(1);
});

it("records why a wake could not run for a disabled package, and does not run it", () => {
  const clock = fakeTimers();
  const fake = fakeViews();
  const held: string[] = [];
  startWakeHost({
    views: fake.views,
    timers: clock.timers,
    onHeld: (_package, _command, reason) => held.push(reason),
  });
  fake.set({
    records: [{ ...commandRecord("scheduler", "schedule"), state: "detached" }],
    deliveries: [panel(clock.now() + 1000, "d1")],
  });
  clock.advance(1000);
  expect(fake.runs).toEqual([]);
  expect(held).toEqual(["the package is detached"]);
});

it("runs a wake only in the profile that registered it", () => {
  const clock = fakeTimers();
  const fake = fakeViews();
  const held: string[] = [];
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  startWakeHost({
    views: fake.views,
    timers: clock.timers,
    onHeld: (_package, _command, reason) => held.push(reason),
  });
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  fake.setProfile("b");
  fake.set({ deliveries: [] });
  clock.advance(1000);
  expect(fake.runs).toEqual([]);
  expect(held).toEqual(["profile a is not the open profile"]);
  fake.setProfile("a");
  fake.set({});
  expect(fake.runs).toEqual([{ packageId: "scheduler", name: "schedule", text: "fire" }]);
});

it("adopts a wake kept without a profile into the open profile", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "wakes.json");
  const at = fakeTimers().now() + 5000;
  writeFileSync(
    file,
    JSON.stringify({
      [JSON.stringify(["scheduler", "scheduler"])]: { at, command: "schedule", text: "fire" },
    }),
  );
  const { clock } = setup(file);
  expect(clock.pending).toBe(1);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    [JSON.stringify(["a", "scheduler", "scheduler", ""])]: {
      at,
      command: "schedule",
      text: "fire",
    },
  });
});

it("does not run a wake in a package from another origin", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "wakes.json");
  const key = JSON.stringify(["a", "scheduler", "scheduler", "local"]);
  writeFileSync(file, JSON.stringify({ [key]: { at: 1, command: "schedule", text: "x" } }));
  const { clock, fake } = setup(file);
  clock.advance(0);
  expect(fake.runs).toEqual([]);
});

it("sets a damaged wakes file aside, says so, and keeps new wakes", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "wakes.json");
  writeFileSync(file, "{not json");
  const problems: string[] = [];
  const clock = fakeTimers();
  const fake = fakeViews();
  startWakeHost({
    views: fake.views,
    timers: clock.timers,
    file,
    onProblem: (message) => problems.push(message),
  });
  expect(readFileSync(asides(file)[0] as string, "utf8")).toBe("{not json");
  expect(problems).toHaveLength(1);
  fake.set({ deliveries: [panel(clock.now() + 60_000, "d1")] });
  expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toHaveLength(1);
  expect(asides(file)).toHaveLength(1);
});

it("keeps both damaged copies when the wakes file is damaged twice", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "wakes.json");
  for (const damage of ["first damage", "second damage"]) {
    writeFileSync(file, damage);
    startWakeHost({ views: fakeViews().views, timers: fakeTimers().timers, file });
  }
  expect(
    asides(file)
      .map((name) => readFileSync(name, "utf8"))
      .toSorted(),
  ).toEqual(["first damage", "second damage"]);
});

it("skips only a wake whose key is not JSON and says so", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-wake-"));
  boxes.push(dir);
  const file = join(dir, "wakes.json");
  const good = JSON.stringify(["a", "scheduler", "scheduler", "local"]);
  const wake = { at: 1, command: "schedule", text: "x" };
  writeFileSync(file, JSON.stringify({ "not json": wake, [good]: wake }));
  const problems: string[] = [];
  startWakeHost({
    views: fakeViews().views,
    timers: fakeTimers().timers,
    file,
    onProblem: (message) => problems.push(message),
  });
  expect(asides(file)).toEqual([]);
  expect(problems).toHaveLength(1);
  const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  expect(Object.keys(kept)).toEqual([good]);
});

it("reports a wake command that fails to run", async () => {
  const clock = fakeTimers();
  const fake = fakeViews();
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  const problems: string[] = [];
  const failing: WakeViews = { ...fake.views, run: () => Promise.reject(new Error("no session")) };
  startWakeHost({
    views: failing,
    timers: clock.timers,
    onProblem: (message) => problems.push(message),
  });
  fake.set({ deliveries: [panel(clock.now() + 1000, "d1")] });
  clock.advance(1000);
  await Promise.resolve();
  expect(problems).toEqual(["wake scheduler/schedule failed: no session"]);
});

it("spaces a view's runs by 5 seconds and holds it after five failures in a row", async () => {
  const clock = fakeTimers();
  const fake = fakeViews();
  let serial = 0;
  const held: string[] = [];
  const times: number[] = [];
  const publish = () => fake.set({ deliveries: [panel(clock.now(), `again-${++serial}`)] });
  const stop = startWakeHost({
    views: {
      ...fake.views,
      run: () => {
        times.push(clock.now());
        return Promise.reject(new Error("no session"));
      },
    },
    timers: clock.timers,
    onHeld: (_packageId, _command, reason) => held.push(reason),
  });
  fake.set({ records: [commandRecord("scheduler", "schedule")] });
  for (let i = 0; i < 8; i++) {
    publish();
    clock.advance(5000);
    await Promise.resolve();
  }
  stop();
  expect(times).toHaveLength(5);
  expect(times.slice(1).map((at, i) => at - (times[i] ?? 0))).toEqual([5000, 5000, 5000, 5000]);
  expect(held[0]).toContain("5 times");
});
