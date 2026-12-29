import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MAX_FAILURES, Store } from "../src/store.ts";
import { app, at, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

// Friday 2026-12-04 10:30 local.
const NOW = at(2026, 12, 4, 10, 30);

it("adds schedules, keeps them in the data folder and numbers them for good", async () => {
  const dir = folder();
  const t = app(dir, NOW);
  expect(await t.run("every weekday 9:00 run: summarize open PRs")).toContain(
    "Added #1 (every weekday 9:00): runs Mon 09:00",
  );
  expect(await t.run("add in 20m remind me to check the deploy")).toContain(
    "Added #2 (in 20m): reminds today 10:50, in 20 min.",
  );
  expect(t.node("job:1")).toMatchObject({ label: "#1 every weekday 9:00" });
  expect(t.texts()).toContain("Run: summarize open PRs");
  expect(t.texts()).toContain("Next: Mon 09:00 · in 3 days");
  expect(t.texts()).toContain("Remind: check the deploy");
  // A new process reads the same file; ids never come back after a delete.
  const later = app(dir, NOW);
  await later.run("delete 2");
  await later.run("every 2h run: poll");
  expect(later.node("job:3")).toBeDefined();
  expect(later.node("job:2")).toBeUndefined();
  expect(JSON.parse(readFileSync(join(dir, "schedules.json"), "utf8")).seq).toBe(3);
});

it("lists, pauses, resumes and deletes by number, and says what it cannot do", async () => {
  const t = app(folder(), NOW);
  await t.run("every 30m run: a");
  expect(await t.run("pause 1")).toBe("Paused #1.");
  expect(t.node("job:1")).toMatchObject({ label: "#1 every 30m (paused)" });
  expect(t.buttons()).toContain("Resume");
  expect(t.wake()).toBeUndefined();
  t.at(NOW + 2 * 3_600_000);
  expect(await t.run("resume #1")).toBe("Resumed #1: next today 13:00.");
  expect(t.buttons()).toContain("Pause");
  expect(await t.run("delete 1")).toBe("Deleted #1.");
  expect(await t.run("list")).toContain("Use /schedule");
  expect(await t.run("delete 9")).toBe("No schedule #9.");
  expect(await t.run("pause")).toContain("by its number");
  expect(await t.run("run: no time given")).toContain("When? Try:");
  expect(await t.run("in 5m do something")).toContain("Say what to do");
});

it("asks the host to wake the command at the earliest time that is waiting, and at none when nothing is", async () => {
  const t = app(folder(), NOW);
  await t.run("list");
  expect(t.wake()).toBeUndefined();
  await t.run("every weekday 9:00 run: a");
  await t.run("in 20m remind me to b");
  const soon = at(2026, 12, 4, 10, 50);
  expect(t.wake()).toEqual({ kind: "text", nodeId: `wake:${soon}:schedule`, text: "fire" });
  await t.run("pause 2");
  expect(t.wake()).toMatchObject({ nodeId: `wake:${at(2026, 12, 7, 9)}:schedule` });
  await t.run("delete 1");
  expect(t.wake()).toBeUndefined();
});

it("shows a due reminder as a notification and finishes a one-time schedule", async () => {
  const t = app(folder(), NOW);
  await t.run("in 20m remind me to check the deploy");
  t.at(at(2026, 12, 4, 10, 50));
  expect(await t.run("fire")).toBe("Reminded #1.");
  expect(t.notices).toEqual(["Reminder: check the deploy"]);
  expect(t.texts().join("\n")).toContain("Next: never");
  expect(t.texts().join("\n")).toContain("Done today 10:50");
  expect(t.wake()).toBeUndefined();
  expect(t.buttons()).not.toContain("Pause");
  expect(await t.run("fire")).toBe("Nothing is due.");
  expect(t.notices).toHaveLength(1);
});

it("fires a limit-reset schedule once the reset time has come, never before, and is done after", async () => {
  const t = app(folder(), NOW);
  expect(await t.run("at limit reset 3:40pm remind me to resume the refactor")).toContain(
    "Added #1 (at limit reset 3:40pm): reminds today 15:41",
  );
  expect(t.wake()).toMatchObject({ nodeId: `wake:${at(2026, 12, 4, 15, 41)}:schedule` });
  t.at(at(2026, 12, 4, 15, 40));
  expect(await t.run("fire")).toBe("Nothing is due.");
  expect(t.notices).toEqual([]);
  t.at(at(2026, 12, 4, 15, 41));
  expect(await t.run("fire")).toBe("Reminded #1.");
  expect(t.notices).toEqual(["Reminder: resume the refactor"]);
  expect(t.wake()).toBeUndefined();
  expect(await t.run("fire")).toBe("Nothing is due.");
});

it("runs a due prompt as a job in the tray and keeps the answer", async () => {
  const t = app(folder(), NOW, { answer: "Three PRs are open: #4, #7, #9." });
  await t.run("every weekday 9:00 run: summarize open PRs");
  t.at(at(2026, 12, 7, 9, 0));
  expect(await t.run("fire")).toBe("Ran #1 (0 tokens, $0.0000 so far).");
  const kinds = t.effects.map((effect) => effect["kind"]);
  expect(kinds.filter((kind) => kind !== "presentation.publish")).toEqual([
    "job.register",
    "model.submit",
  ]);
  expect(t.effects.find((effect) => effect["kind"] === "job.register")).toMatchObject({
    jobId: `schedule-1-${at(2026, 12, 7, 9)}`,
    title: "Scheduled #1: summarize open PRs",
    stoppable: false,
  });
  expect(t.effects.find((effect) => effect["kind"] === "model.submit")).toEqual({
    kind: "model.submit",
    text: "summarize open PRs",
    admission: "read-only",
  });
  expect(t.reports).toEqual([
    {
      jobId: `schedule-1-${at(2026, 12, 7, 9)}`,
      status: "exited",
      exitCode: 0,
      append: "Three PRs are open: #4, #7, #9.",
    },
  ]);
  // The next run moves to Tuesday, and the answer can be copied.
  expect(t.wake()).toMatchObject({ nodeId: `wake:${at(2026, 12, 8, 9)}:schedule` });
  expect(t.texts().join("\n")).toContain("Done today 09:00 (see /jobs): Three PRs");
  expect(t.node("payload:r1")).toMatchObject({ text: "Three PRs are open: #4, #7, #9." });
  expect(t.buttons()).toContain("Copy result");
  expect(t.node("client:insert:/schedule fire 1")).toMatchObject({ label: "Run now" });
});

it("reports a failed run, and still runs when the tray refuses the job", async () => {
  const failing = app(folder(), NOW, { answer: new Error("queue is full") });
  await failing.run("in 1m run: a");
  failing.at(NOW + 60_000);
  expect(await failing.run("fire")).toBe(
    "Failed #1: failed (queue is full) (0 tokens, $0.0000 so far).",
  );
  expect(failing.reports).toMatchObject([
    { status: "failed", exitCode: 1, append: "failed (queue is full)" },
  ]);
  expect(failing.texts().join("\n")).toContain("Failed today 10:31");

  const noTray = app(folder(), NOW, { tray: false });
  await noTray.run("in 1m run: a");
  noTray.at(NOW + 60_000);
  expect(await noTray.run("fire")).toBe("Ran #1 (0 tokens, $0.0000 so far).");
  expect(noTray.reports).toEqual([]);
  expect(noTray.texts().join("\n")).not.toContain("see /jobs");
});

it("runs one prompt a call and leaves the next due one for the following wake", async () => {
  const t = app(folder(), NOW);
  await t.run("in 1m run: first");
  await t.run("in 2m run: second");
  await t.run("in 3m remind me to third");
  t.at(NOW + 10 * 60_000);
  expect(await t.run("fire")).toBe("Reminded #3. Ran #1 (0 tokens, $0.0000 so far).");
  expect(t.wake()).toMatchObject({ nodeId: `wake:${NOW + 2 * 60_000}:schedule` });
  expect(await t.run("fire")).toBe("Ran #2 (0 tokens, $0.0000 so far).");
  expect(t.wake()).toBeUndefined();
});

it("runs a named schedule now without moving its pattern", async () => {
  const t = app(folder(), NOW);
  await t.run("every weekday 9:00 remind me to stand up");
  expect(await t.run("fire 1")).toBe("Reminded #1.");
  expect(t.notices).toEqual(["Reminder: stand up"]);
  expect(t.wake()).toMatchObject({ nodeId: `wake:${at(2026, 12, 7, 9)}:schedule` });
  expect(await t.run("fire 5")).toBe("No schedule #5.");
});

it("does not fire a paused schedule, and resuming one that is overdue waits for its next time", async () => {
  const t = app(folder(), NOW);
  await t.run("every weekday 9:00 remind me to stand up");
  await t.run("pause 1");
  t.at(at(2026, 12, 8, 12));
  expect(await t.run("fire")).toBe("Nothing is due.");
  expect(await t.run("resume 1")).toBe("Resumed #1: next tomorrow 09:00.");
});

const nodeCount = (t: ReturnType<typeof app>) =>
  t.texts().length + t.buttons().length + (t.panels.at(-1)?.children.length ?? 0);

it("limits how many schedules there are and how long a prompt is", async () => {
  const t = app(folder(), NOW);
  for (let n = 1; n <= 12; n++) await t.run(`in ${n}h remind me to ${n}`);
  expect(await t.run("in 13h remind me to 13")).toContain("12 schedules is the most");
  expect(await t.run(`in 1h run: ${"x".repeat(1501)}`)).toContain("under 1500");
  expect(nodeCount(t)).toBeLessThan(128);
});

it("adds from the panel's field and acts on its buttons", async () => {
  const t = app(folder(), NOW);
  await t.run("list");
  expect(t.buttons()).toEqual(["Add schedule", "Refresh"]);
  await t.type("draft", "every 2h run: poll");
  expect(t.node("draft")).toMatchObject({ value: "every 2h run: poll" });
  await t.press("add");
  expect(t.texts()[0]).toContain("Added #1 (every 2h)");
  expect(t.node("draft")).toMatchObject({ value: "" });
  await t.press("pause:1");
  expect(t.texts()[0]).toBe("Paused #1.");
  await t.press("delete:1");
  expect(t.texts()[0]).toBe("Deleted #1.");
  expect(t.node("job:1")).toBeUndefined();
  await t.press("nothing");
  expect(t.texts()[0]).toBe("That action is no longer available.");
  await t.press("client:insert:/schedule fire 1");
  expect(t.texts()[0]).toContain("Buttons that fill the message");
  await t.type("draft", "x".repeat(2001));
  expect(t.texts()[0]).toBe("That text is too long.");
  await t.type("draft", "in 5m nonsense");
  await t.press("add");
  expect(t.texts()[0]).toContain("Say what to do");
});

it("sets a file it cannot read aside instead of losing or crashing on it", async () => {
  const dir = folder();
  writeFileSync(join(dir, "schedules.json"), "{not json");
  const t = app(dir, NOW);
  expect(await t.run("in 5m remind me to a")).toContain("Added #1");
  expect(
    readFileSync(
      join(dir, readdirSync(dir).find((name) => name.startsWith("schedules.json.bad-")) ?? ""),
      "utf8",
    ),
  ).toBe("{not json");
  writeFileSync(
    join(dir, "schedules.json"),
    JSON.stringify({ seq: 4, jobs: [{ id: 4, nonsense: true }] }),
  );
  expect(await t.run("in 5m remind me to b")).toContain("Added #5");
});

it("publishes with the revision the last publication returned", async () => {
  const t = app(folder(), NOW);
  await t.run("list");
  await t.run("list");
  const published = t.effects.filter((effect) => effect["kind"] === "presentation.publish");
  expect(published.map((effect) => effect["expectedRevision"])).toEqual(["v0", "v1"]);
});

it("starts empty only when there is no file, and refuses to empty one it cannot read", () => {
  const dir = folder();
  const store = new Store(dir);
  expect(store.read()).toEqual({ seq: 0, jobs: [] });
  mkdirSync(join(dir, "schedules.json"));
  expect(() => store.read()).toThrow(/EISDIR/u);
});

it("counts what a failed run used", async () => {
  const t = app(folder(), NOW, {
    answer: new Error("model stopped"),
    usage: { tokens: 1200, costUsd: 0.25, unpriced: false },
  });
  await t.run("in 1m run: a");
  t.at(NOW + 60_000);
  expect(await t.run("fire")).toBe(
    "Failed #1: failed (model stopped) (1200 tokens, $0.2500 so far).",
  );
});

it("does not fire a schedule made 31 days ago unless it was kept", async () => {
  const later = NOW + 31 * 24 * 3_600_000;
  const t = app(folder(), NOW);
  await t.run("every 10m run: a");
  await t.run("every 10m run: b");
  await t.run("keep 2");
  t.at(later);
  await t.run("fire");
  const sent = t.effects.filter((effect) => effect["kind"] === "model.submit");
  expect(JSON.stringify(sent)).not.toContain('"a"');
  expect(sent).toHaveLength(1);
  expect(t.node("job:1")).toMatchObject({ label: "#1 every 10m (paused)" });
});

it("pauses a schedule whose runs keep taking the process down", async () => {
  const dir = folder();
  await app(dir, NOW).run("every 10m run: a");
  let now = NOW;
  for (let stop = 1; stop <= MAX_FAILURES; stop += 1) {
    now += 10 * 60_000;
    const cut = app(dir, now, { hangs: true });
    void cut.run("fire");
    await expect.poll(() => new Store(dir).read().jobs[0]?.failures).toBe(stop);
    await expect
      .poll(() => cut.effects.some((effect) => effect["kind"] === "model.submit"))
      .toBe(true);
  }
  const t = app(dir, now + 10 * 60_000);
  expect(await t.run("fire")).toContain("did not finish 5 times in a row and is paused");
  expect(t.effects.some((effect) => effect["kind"] === "model.submit")).toBe(false);
  expect(t.wake()).toBeUndefined();
});

it("pauses a due run it cannot check the budget for, and still shows a reminder", async () => {
  const dir = folder();
  const setUp = app(dir, NOW);
  await setUp.run("in 1m run: a");
  await setUp.run("in 1m remind me to stand up");
  const t = app(dir, NOW + 60_000, { settings: { maxCostUsd: "five" } });
  expect(await t.run("fire")).toContain(
    "Schedule #1 did not run and is paused: maxCostUsd must be",
  );
  expect(t.notices).toContain("Reminder: stand up");
  expect(t.wake()).toBeUndefined();
  // Nothing was used up: once the setting is right, the same schedule runs.
  expect(await app(dir, NOW + 120_000).run("fire 1")).toContain("Ran #1");
});

it("stops a schedule whose cost budget cannot be checked", async () => {
  const t = app(folder(), NOW, {
    settings: { maxCostUsd: "5" },
    usage: { tokens: 10, costUsd: 0, unpriced: true },
  });
  await t.run("every 10m run: a");
  t.at(NOW + 10 * 60_000);
  await t.run("fire");
  expect(t.notices.join()).toContain("a model it used has no price");
  expect(t.wake()).toBeUndefined();
});
