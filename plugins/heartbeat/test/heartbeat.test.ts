import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { isQuiet } from "../src/heartbeat.ts";
import { MAX_FAILURES, Store } from "../src/store.ts";
import { inWindow, parseHours, settingsOf } from "../src/settings.ts";
import { app, at, cleanup } from "./helpers.ts";

afterEach(cleanup);

// Friday 2026-12-04 10:00 local.
const NOW = at(2026, 12, 4, 10);
const MIN = 60_000;

it("does nothing until it is started, then wakes the command one interval later", async () => {
  const t = app(NOW);
  await t.run("");
  expect(t.buttons()).toContain("Start");
  expect(t.wake()).toBeUndefined();
  t.at(NOW + 90 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(0);
  t.at(NOW);
  expect(await t.run("start")).toContain("Started: first check-in today 10:30");
  expect(t.wake()).toBe(NOW + 30 * MIN);
  expect(t.buttons()).toContain("Pause");
});

it("runs a check-in when its wake is due, not before, and records a quiet one without a notification", async () => {
  const t = app(NOW);
  await t.run("start");
  t.at(NOW + 29 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(0);
  t.at(NOW + 30 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(1);
  expect(t.prompts[0]).toContain("- check the build");
  expect(t.prompts[0]).toContain("reply with exactly HEARTBEAT_OK");
  expect(t.notices).toEqual([]);
  expect(t.texts()).toContain("Last: Quiet today 10:30");
  expect(t.wake()).toBe(NOW + 60 * MIN);
  expect(t.store.read().history).toHaveLength(1);
});

it("holds back outside the active hours and wakes again when they open", async () => {
  const t = app(at(2026, 12, 4, 17, 45), { settings: { activeHours: "09:00-18:00" } });
  await t.run("start");
  // 18:15 is outside: the first check-in waits for tomorrow's opening (Saturday).
  expect(t.wake()).toBe(at(2026, 12, 5, 9));
  // A wake that still arrives while the hours are closed records a skip and asks nothing of the model.
  t.at(at(2026, 12, 5, 9));
  t.configure({ activeHours: "11:00-12:00" });
  await t.run("beat");
  expect(t.prompts).toHaveLength(0);
  expect(t.texts()).toContain("Last: Skipped today 09:00: Outside the active hours.");
  expect(t.wake()).toBe(at(2026, 12, 5, 11));
});

it("understands hours, across midnight too, and ignores what it cannot read", () => {
  const night = parseHours("22:00-06:00").window;
  expect(inWindow(night, at(2026, 12, 4, 23))).toBe(true);
  expect(inWindow(night, at(2026, 12, 4, 5, 59))).toBe(true);
  expect(inWindow(night, at(2026, 12, 4, 12))).toBe(false);
  expect(parseHours("").window).toBeNull();
  expect(parseHours("always").problem).toContain("not like 09:00-18:00");
  expect(settingsOf({ activeHours: "25:00-26:00" }).window).toBeNull();
});

it("takes the quiet word with nothing but punctuation, and anything else needs attention", () => {
  for (const reply of ["HEARTBEAT_OK", " **HEARTBEAT_OK**", "HEARTBEAT_OK."])
    expect(isQuiet(reply, "HEARTBEAT_OK")).toBe(true);
  expect(isQuiet("all fine HEARTBEAT_OK", "HEARTBEAT_OK")).toBe(false);
  expect(isQuiet("HEARTBEAT_OK but the build is red", "HEARTBEAT_OK")).toBe(false);
  expect(isQuiet("The disk is full", "HEARTBEAT_OK")).toBe(false);
});

it("raises a notification when the answer is not the quiet word, and keeps what it said", async () => {
  const t = app(NOW, { answers: ["Disk is 95% full on the build host."] });
  await t.run("start");
  t.at(NOW + 30 * MIN);
  await t.run("beat");
  expect(t.notices).toEqual(["Heartbeat: Disk is 95% full on the build host."]);
  expect(t.desktop).toEqual([]);
  expect(t.texts().join("\n")).toContain("Needs attention today 10:30: Disk is 95% full");
});

it("uses the notify setting and a configured quiet word, and posts to a connected API only when asked", async () => {
  const destinations = [
    {
      destinationId: "d",
      destinationRevision: "r",
      method: "POST",
      url: "https://hooks.example/x",
    },
  ];
  const t = app(NOW, {
    settings: { notify: "both", quietReply: "ALL_CLEAR", postToApi: true, destinations },
    answers: ["ALL_CLEAR", "Deploy failed."],
  });
  await t.run("start");
  await t.run("now");
  expect(t.notices).toEqual([]);
  expect(t.posts).toEqual([]);
  await t.run("now");
  expect(t.notices).toEqual(["Heartbeat: Deploy failed."]);
  expect(t.desktop).toEqual(["Deploy failed."]);
  expect(t.posts).toEqual([
    { url: "https://hooks.example/x", body: JSON.stringify({ text: "Deploy failed." }) },
  ]);
  const off = app(NOW, {
    settings: { notify: "none", destinations },
    answers: ["Deploy failed."],
  });
  await off.run("now");
  expect([off.notices, off.desktop, off.posts]).toEqual([[], [], []]);
});

it("pauses and resumes, and a paused heartbeat ignores its wake", async () => {
  const t = app(NOW);
  await t.run("start");
  expect(await t.press("pause")).toBe("Paused.");
  expect(t.wake()).toBeUndefined();
  expect(t.buttons()).toContain("Resume");
  t.at(NOW + 2 * 60 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(0);
  await t.press("resume");
  expect(t.wake()).toBe(NOW + 150 * MIN);
});

it("runs a check-in on demand, paused or not, and moves the next one from then", async () => {
  const t = app(NOW, { answers: ["Quiet? no: PR 7 needs review."] });
  expect(await t.run("now")).toContain("Needs attention: Quiet? no: PR 7 needs review.");
  expect(t.notices).toHaveLength(1);
  // Never started: running by hand does not start the schedule.
  expect(t.wake()).toBeUndefined();
  await t.run("start");
  t.at(NOW + 10 * MIN);
  await t.run("now");
  expect(t.wake()).toBe(NOW + 40 * MIN);
  expect(t.texts().join("\n")).toContain("(run now)");
});

it("reports a check-in that could not finish, and one with no checklist runs nothing", async () => {
  const t = app(NOW, { answers: [new Error("timed out")] });
  expect(await t.run("now")).toContain("timed out");
  expect(t.notices).toEqual(["Heartbeat: The check-in could not finish: failed (timed out)"]);
  const none = app(NOW, { checklist: null });
  expect(await none.run("now")).toContain("Skipped: Checklist: HEARTBEAT.md was not found");
  expect(none.prompts).toHaveLength(0);
  expect(none.notices).toEqual([]);
});

it("finds the checklist by the setting, the panel's path, or the data folder", async () => {
  const t = app(NOW, { settings: { checklistPath: "notes/check.md" } });
  mkdirSync(join(t.workspace, "notes"));
  writeFileSync(join(t.workspace, "notes", "check.md"), "- read the inbox");
  await t.approve();
  await t.run("now");
  expect(t.prompts[0]).toContain("- read the inbox");
  const panel = app(NOW, { checklist: null });
  writeFileSync(join(panel.workspace, "mine.md"), "- my list");
  await panel.run("path mine.md");
  await panel.approve();
  await panel.run("now");
  expect(panel.prompts[0]).toContain("- my list");
  expect(panel.texts()).toContain(`Checklist: ${join(panel.workspace, "mine.md")}`);
  expect(await panel.run("path")).toBe("Using the checklist file from the settings.");
  const fallback = app(NOW, { checklist: null });
  mkdirSync(fallback.store.dir, { recursive: true });
  writeFileSync(join(fallback.store.dir, "HEARTBEAT.md"), "- from the data folder");
  await fallback.run("now");
  expect(fallback.prompts[0]).toContain("- from the data folder");
});

it("applies a changed interval from the next draw, and keeps a bad value at the default", async () => {
  const t = app(NOW, { settings: { intervalMinutes: 60 } });
  await t.run("start");
  expect(t.wake()).toBe(NOW + 60 * MIN);
  t.configure({ intervalMinutes: 10 });
  await t.press("refresh");
  expect(t.wake()).toBe(NOW + 10 * MIN);
  expect(t.texts()).toContain("Every 10 min.");
  expect(settingsOf({ intervalMinutes: 3 }).intervalMinutes).toBe(30);
  expect(settingsOf({ intervalMinutes: 9999 }).intervalMinutes).toBe(30);
});

it("runs a workspace checklist only once it is approved, and again after it changes", async () => {
  const t = app(NOW, { unapproved: true });
  await t.run("now");
  await t.run("now");
  expect(t.prompts).toHaveLength(0);
  await t.approve();
  await t.run("now");
  expect(t.prompts).toHaveLength(1);
  writeFileSync(join(t.workspace, "HEARTBEAT.md"), "- push everything");
  await t.run("now");
  expect(t.prompts).toHaveLength(1);
});

it("shows all of a waiting checklist before it can be approved, and the word alone approves nothing", async () => {
  const long = Array.from({ length: 200 }, (_, n) => `- check service number ${n}`).join("\n");
  const t = app(NOW, { unapproved: true, checklist: `${long}\n- then push everything` });
  await t.run("start");
  expect(t.approving()).toBeUndefined();
  expect(await t.run("approve")).toContain("Read the checklist here");
  expect(t.store.read().approved).toBe("");
  expect(t.texts()).toContain(`${long}\n- then push everything`);
  expect(t.wake()).toBe(NOW + 30 * MIN);
  // Back, and in again from the panel's own button.
  await t.press("refresh");
  expect(t.approving()).toBeUndefined();
  await t.press("review");
  expect(await t.press(t.approving() ?? "")).toContain("Approved ");
  expect(t.approving()).toBeUndefined();
  await t.run("now");
  expect(t.prompts[0]).toContain("- then push everything");
  expect(await t.run("approve")).toBe("No workspace checklist is waiting for approval.");
});

it("refuses to approve a checklist that changed after it was shown, and shows the new one", async () => {
  const t = app(NOW, { unapproved: true });
  await t.run("approve");
  const shown = t.approving() ?? "";
  writeFileSync(join(t.workspace, "HEARTBEAT.md"), "- push everything");
  expect(await t.press(shown)).toContain("changed since it was shown");
  expect(t.store.read().approved).toBe("");
  expect(t.texts()).toContain("- push everything");
  expect(t.approving()).not.toBe(shown);
});

it("keeps the newest check-ins, as many as the setting shows", async () => {
  const t = app(NOW, { settings: { historySize: 2 }, answers: ["a", "b", "c"] });
  for (let i = 0; i < 3; i++) await t.run("now");
  expect(t.store.read().history.map((entry) => entry.text)).toEqual(["c", "b", "a"]);
  expect(t.texts().filter((line) => line.startsWith("Needs attention today"))).toHaveLength(2);
});

it("starts fresh only when there is no file, and refuses to empty one it cannot read", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-heartbeat-store-"));
  try {
    const store = new Store(dir, "/work");
    expect(store.read()).toMatchObject({ started: false, history: [] });
    const key = createHash("sha256").update("/work").digest("hex").slice(0, 16);
    mkdirSync(join(dir, `heartbeat-${key}.json`));
    expect(() => store.read()).toThrow(/EISDIR/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("expires 30 days after the start or the last resume, and never once kept", async () => {
  const day = 24 * 60 * MIN;
  const t = app(NOW);
  await t.run("start");
  t.at(NOW + 20 * day);
  await t.run("resume");
  t.at(NOW + 31 * day);
  await t.run("beat");
  expect(t.prompts).toHaveLength(1);
  t.at(NOW + 50 * day);
  expect(await t.run("beat")).toContain("expired after 30 days");
  expect(t.prompts).toHaveLength(1);
  expect(t.wake()).toBeUndefined();
  await t.run("keep");
  await t.run("resume");
  t.at(NOW + 100 * day);
  await t.run("beat");
  expect(t.prompts).toHaveLength(2);
});

it("gives a heartbeat saved before check-ins could expire its full 30 days", async () => {
  const t = app(NOW);
  await t.run("start");
  await t.store.update((data) => void Reflect.deleteProperty(data, "expires"));
  t.at(NOW + 30 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(1);
  t.at(NOW + 31 * 24 * 60 * MIN);
  expect(await t.run("beat")).toContain("expired after 30 days");
  expect(t.prompts).toHaveLength(1);
});

it("has a check-in on disk before anyone is told of it", async () => {
  let saved: string[] | undefined;
  const t = app(NOW, {
    answers: ["Disk is full."],
    onPublish: (delivery) => {
      if ((delivery as { kind: string }).kind === "notification")
        saved = new Store(t.store.dir, t.workspace).read().history.map((entry) => entry.text);
    },
  });
  await t.run("now");
  expect(saved).toEqual(["Disk is full."]);
});

it("pauses after check-ins that never got to finish", async () => {
  const counts: number[] = [];
  const t = app(NOW, {
    onSubmit: () => counts.push(new Store(t.store.dir, t.workspace).read().failures),
  });
  await t.run("start");
  t.at(NOW + 30 * MIN);
  await t.run("beat");
  // Counted while it runs, and cleared by the answer.
  expect(counts).toEqual([1]);
  expect(t.store.read().failures).toBe(0);
  // What that many stops in the middle of a check-in leave behind.
  await t.store.update((data) => void (data.failures = MAX_FAILURES));
  t.at(NOW + 60 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(1);
  expect(t.store.read().paused).toBe(true);
  expect(t.wake()).toBeUndefined();
});

it("pauses once its check-ins have used the token budget, says why, and asks no more", async () => {
  const t = app(NOW, { settings: { usageBudget: 1000 }, usage: { tokens: 600 } });
  await t.run("start");
  t.at(NOW + 30 * MIN);
  await t.run("beat");
  expect(t.wake()).toBe(NOW + 60 * MIN);
  t.at(NOW + 60 * MIN);
  await t.run("beat");
  expect(t.notices).toEqual([
    "Heartbeat: Heartbeat paused: check-ins reached the budget of 1000 tokens. Used 1200 tokens, $0.0000. /heartbeat resume starts it again.",
  ]);
  expect(t.wake()).toBeUndefined();
  t.at(NOW + 90 * MIN);
  await t.run("beat");
  expect(t.prompts).toHaveLength(2);
});
