import { afterEach, describe, expect, it, vi } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { announceNotice } from "../../../../../apps/sypi/src/features/notifications/observers.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { showToast } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { notificationCenter } from "../../../../../apps/sypi/src/features/notification-center/index.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const stack: Feature = {
  id: "stack",
  install(context) {
    const undo = [statusline, toastsFeature, notificationCenter].map((f) => f.install(context));
    return () => undo.toReversed().forEach((step) => step());
  },
};

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  mounted = await mountFeature(stack, ["statusline", "toasts", "palette"], {
    // Transitions would move a button between finding it and pressing it.
    // A toast must not time out in the middle of a test that is not about its timing.
    settings: {
      ...settings,
      toasts: { durationMs: 120_000, ...settings["toasts"] },
      progress: { reduceMotion: true },
    },
    rows: 50,
    columns: 120,
  });
  return mounted;
}
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

const open = async (t: Mounted) => {
  await t.actions.run("center.open");
  await t.settle();
};
const freezeDate = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};
const runNotice = {
  event: "runFinished",
  title: "Run finished",
  body: "The agent is done.",
  sessionId: "s1",
} as const;

describe("notification center", () => {
  it("counts unread toasts in the status line, in the settings' words, and hides the badge when asked", async () => {
    const t = await mount();
    showToast(t.app, { text: "alpha" });
    showToast(t.app, { text: "beta" });
    await t.settle();
    expect(t.view.frame()).toContain("2 new");
    t.config.set(configWith({ center: { badge: "{n} unread" } }));
    await t.settle();
    expect(t.view.frame()).toContain("2 unread");
    t.config.set(configWith({ center: { showBadge: false } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("unread");
  });

  it("keeps toasts after they are gone and at most `limit` of them, newest first", async () => {
    const t = await mount({ toasts: { durationMs: 10 }, center: { limit: 10 } });
    for (let n = 1; n <= 12; n++) showToast(t.app, { text: `note-${String(n).padStart(2, "0")}` });
    await eventually(async () => {
      await t.settle();
      expect(t.view.frame()).not.toContain("note-12");
    });
    await open(t);
    const frame = t.view.frame();
    expect(frame).not.toContain("note-02");
    expect(frame).toContain("note-03");
    expect(frame.indexOf("note-12")).toBeLessThan(frame.indexOf("note-11"));
  });

  it("records nothing when the center is off, and refuses to open", async () => {
    const t = await mount({ center: { enabled: false } });
    showToast(t.app, { text: "ignored" });
    await t.settle();
    expect(t.view.frame()).not.toContain("new");
    const result = await t.actions.run("center.open");
    expect(result).toEqual({ ok: false, reason: "The notification center is off" });
  });

  it("lists entries by day with the source and the carried action, which runs and closes the panel", async () => {
    freezeDate("2026-03-10T09:00:00");
    const t = await mount({ toasts: { enabled: false } });
    const ran: (string | undefined)[] = [];
    t.actions.register({ id: "session.resume", title: "x", run: (a) => void ran.push(a) });
    showToast(t.app, { text: "older note" });
    vi.setSystemTime(new Date("2026-03-11T09:30:00"));
    announceNotice(t.app, runNotice);
    showToast(t.app, { text: "copied it", from: "demo", source: "plugin" });
    await open(t);
    const frame = t.view.frame();
    expect(frame).toContain("Today");
    expect(frame).toContain("Yesterday");
    expect(frame.indexOf("Today")).toBeLessThan(frame.indexOf("Yesterday"));
    expect(frame).toContain("demo  9:30 AM");
    await t.view.user.press(t.view.getByText("Open session"));
    expect(ran).toEqual(["s1"]);
    await t.settle();
    expect(t.view.frame()).not.toContain("Mark all read");
  });

  it("leaves a blank row between entries so unread tints do not run together", async () => {
    const t = await mount({ toasts: { enabled: false } });
    showToast(t.app, { text: "alpha" });
    showToast(t.app, { text: "beta" });
    await open(t);
    const rows = t.view.frame().split("\n");
    // An entry is its text and its source line; the gap makes the next entry start a row later.
    expect(
      rows.findIndex((row) => row.includes("alpha")) -
        rows.findIndex((row) => row.includes("beta")),
    ).toBe(3);
  });

  it("filters by source and severity", async () => {
    const t = await mount({ toasts: { enabled: false } });
    announceNotice(t.app, runNotice);
    showToast(t.app, { tone: "danger", text: "boom happened" });
    showToast(t.app, { text: "fyi only" });
    await open(t);
    await t.view.user.press(t.view.getByRole("button", { name: /Source: All sources/u }));
    expect(t.view.frame()).toContain("Source: Run");
    expect(t.view.frame()).toContain("The agent is done.");
    expect(t.view.frame()).not.toContain("boom happened");
    await t.view.user.press(t.view.getByRole("button", { name: /Source: Run/u }));
    await t.view.user.press(t.view.getByRole("button", { name: /Source: Approval/u }));
    await t.view.user.press(t.view.getByRole("button", { name: /Severity: All severities/u }));
    expect(t.view.frame()).toContain("Severity: danger");
    expect(t.view.frame()).toContain("Nothing here yet");
    expect(t.view.frame()).toContain("tell you here when something needs you");
  });

  it("groups a day under its name and a count, and marks an unread row with the mark", async () => {
    const t = await mount();
    showToast(t.app, { text: "alpha" });
    showToast(t.app, { text: "beta" });
    await t.settle();
    await open(t);
    const rows = t.view.frame().split("\n");
    const day = rows.findIndex((row) => /Today\s+2/u.test(row));
    expect(day).toBeGreaterThan(-1);
    expect(rows.slice(day).filter((row) => row.includes("\u25CF"))).toHaveLength(2);
  });

  it("marks everything read on close, and Mark all read and Clear work from the panel", async () => {
    const t = await mount();
    showToast(t.app, { text: "one" });
    await open(t);
    // The top bar draws its own status dots, so unread is read off the notification's row.
    const row = (): string =>
      t.view
        .frame()
        .split("\n")
        .find((line) => line.includes(" one")) ?? "";
    expect(row()).toContain("\u25CF");
    await t.view.user.press(t.view.getByRole("button", { name: "Mark all read" }));
    await t.settle();
    expect(row()).not.toContain("\u25CF");
    await t.view.user.press(t.view.getByRole("button", { name: "Clear" }));
    expect(t.view.frame()).toContain("Nothing here yet");
    showToast(t.app, { text: "two" });
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.view.frame()).not.toContain("1 new");
  });

  it("leaves entries unread on close when the setting says so", async () => {
    const t = await mount({ center: { readOnClose: false } });
    showToast(t.app, { text: "two" });
    await open(t);
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.view.frame()).toContain("1 new");
  });

  it("do not disturb holds toasts but keeps them in the history", async () => {
    const t = await mount();
    await t.actions.run("center.dnd");
    await t.settle();
    expect(t.view.frame()).toContain("Do not disturb is on");
    expect(t.view.frame()).toContain("do not disturb");
    showToast(t.app, { text: "held back" });
    await t.settle();
    expect(t.view.frame()).not.toContain("held back");
    await open(t);
    expect(t.view.frame()).toContain("held back");
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.actions.run("center.dnd");
    showToast(t.app, { text: "back again" });
    await t.settle();
    expect(t.view.frame()).toContain("back again");
  });

  it("holds toasts inside the daily schedule, across midnight, and not outside it", async () => {
    freezeDate("2026-03-10T23:30:00");
    const t = await mount({
      center: { scheduleEnabled: true, scheduleFrom: "22:00", scheduleTo: "07:00" },
    });
    showToast(t.app, { text: "night toast" });
    await t.settle();
    expect(t.view.frame()).not.toContain("night toast");
    vi.setSystemTime(new Date("2026-03-11T12:00:00"));
    showToast(t.app, { text: "noon toast" });
    await t.settle();
    expect(t.view.frame()).toContain("noon toast");
  });

  it("starts with do-not-disturb on when the setting asks", async () => {
    const t = await mount({ center: { dndOnStart: true } });
    showToast(t.app, { text: "quiet start" });
    await t.settle();
    expect(t.view.frame()).not.toContain("quiet start");
  });

  it("shows a toast's buttons, runs the one pressed with its argument and closes the toast", async () => {
    const t = await mount();
    const ran: (string | undefined)[] = [];
    t.actions.register({ id: "demo.go", title: "x", run: (a) => void ran.push(a) });
    showToast(t.app, {
      text: "build done",
      buttons: [
        { label: "Show logs", actionId: "demo.go", argument: "logs" },
        { label: "Retry", actionId: "demo.go", argument: "retry" },
      ],
    });
    await t.settle();
    expect(t.view.frame()).toContain("Retry");
    await t.view.user.press(t.view.getByText("Retry"));
    expect(ran).toEqual(["retry"]);
    await t.settle();
    expect(t.view.frame()).not.toContain("build done");
    await open(t);
    expect(t.view.frame()).toContain("Show logs");
  });

  it("keeps an approval notice with its view action and skips a job of the shown session", async () => {
    const t = await mount();
    announceNotice(t.app, {
      event: "approval",
      title: "Approval needed",
      body: "waiting",
      sessionId: "s9",
    });
    announceNotice(t.app, { event: "jobFinished", title: "Job ended", body: "twice" });
    await open(t);
    expect(t.view.frame()).toContain("View approval");
    expect(t.view.frame()).not.toContain("Job ended");
  });
});
