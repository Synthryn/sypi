import { showFocus } from "../../../../helpers/sytui-version.ts";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import type { JobEntity } from "../../../../../apps/sypi/src/state/entities.ts";
import { useCopy } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { showToast } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { parseToast, toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { withOrigin } from "../../../../../apps/sypi/src/features/toasts/parse.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

async function mountWith(
  probe: ((slots: SlotRegistry) => void) | undefined,
  settings: Record<string, Record<string, unknown>> = {},
) {
  mounted = await mountFeature(toastsFeature, ["probe", "toasts"], {
    // Transitions would move a button between finding it and pressing it.
    // A toast must not time out in the middle of a test that is not about its timing.
    settings: {
      ...settings,
      toasts: { durationMs: 120_000, ...settings["toasts"] },
      progress: { reduceMotion: true },
    },
    columns: 100,
    rows: 20,
    ...(probe === undefined ? {} : { before: ({ slots }) => probe(slots) }),
  });
  return mounted;
}
const mount = (settings: Record<string, Record<string, unknown>> = {}) =>
  mountWith(undefined, settings);

function CopyButton(): ReactElement {
  const copy = useCopy();
  return <button onClick={() => copy("text")}>copy-me</button>;
}
const copyProbe = (slots: SlotRegistry): void => slots.declare("probe", () => <CopyButton />);

const job = (status: JobEntity["status"], exitCode: number | null) => ({
  id: "job-1",
  callId: "c1",
  label: "pnpm test",
  status,
  startedAt: 1,
  endedAt: status === "running" ? null : 2,
  exitCode,
  signal: null,
  outputBytes: 0,
  tail: "",
});

afterEach(async () => {
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

/** Zero-based [row, column] of the first line containing `text`. */
function where(frame: string, text: string): [number, number] {
  const rows = frame.split("\n");
  const row = rows.findIndex((line) => line.includes(text));
  return [row, row < 0 ? -1 : (rows[row]?.indexOf(text) ?? -1)];
}

describe("toasts on a phone", () => {
  it("keeps the dismiss button on the toast's row, at its right edge", async () => {
    mounted = await mountFeature(toastsFeature, ["toasts"], {
      settings: { toasts: { durationMs: 120_000 }, progress: { reduceMotion: true } },
      columns: 40,
      rows: 20,
    });
    showToast(mounted.app, { tone: "success", text: "Copied to the clipboard" });
    await mounted.settle();
    const rows = mounted.view.frame().split("\n");
    const text = rows.findIndex((line) => line.includes("Copied to the clipboard"));
    expect(rows[text]).toContain("\u2715");
    expect(rows[text]?.indexOf("\u2715")).toBeGreaterThan(30);
  });
});

describe("toasts", () => {
  it("stacks notifications top right by default and stops showing them when turned off", async () => {
    const t = await mount();
    showToast(t.app, { tone: "success", text: "first toast" });
    showToast(t.app, { tone: "info", text: "second toast" });
    await t.settle();
    const [row, column] = where(t.view.frame(), "second toast");
    expect(row).toBeLessThan(6);
    expect(column).toBeGreaterThan(50);
    // The newest is on top.
    expect(row).toBeLessThan(where(t.view.frame(), "first toast")[0]);
    t.config.set((c) => ({ ...c, toasts: { ...c.toasts, enabled: false } }));
    showToast(t.app, { text: "never shown" });
    await t.settle();
    expect(t.view.frame()).not.toContain("never shown");
  });

  it("keeps a blank row between stacked toasts so each reads as its own card", async () => {
    const t = await mount();
    showToast(t.app, { text: "first toast" });
    showToast(t.app, { text: "second toast" });
    await t.settle();
    const frame = t.view.frame();
    // A toast is three rows (one of padding above and below its line); the gap makes it four.
    expect(where(frame, "first toast")[0] - where(frame, "second toast")[0]).toBe(4);
  });

  it("moves to the corner the placement setting names", async () => {
    const t = await mount({ toasts: { placement: "bottom start" } });
    showToast(t.app, { text: "low toast" });
    await t.settle();
    const [row, column] = where(t.view.frame(), "low toast");
    expect(row).toBeGreaterThan(12);
    expect(column).toBeLessThan(10);
  });

  it("keeps at most `max` toasts, dropping the oldest", async () => {
    const t = await mount({ toasts: { max: 2 } });
    for (const text of ["one-toast", "two-toast", "three-toast"]) showToast(t.app, { text });
    await t.settle();
    const frame = t.view.frame();
    expect(frame).not.toContain("one-toast");
    expect(frame).toContain("two-toast");
    expect(frame).toContain("three-toast");
  });

  it("goes away after the duration, but a failure stays until dismissed", async () => {
    const t = await mount({ toasts: { durationMs: 1500 } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    showToast(t.app, { text: "brief toast" });
    showToast(t.app, { tone: "danger", text: "failed toast" });
    await t.settle();
    expect(t.view.frame()).toContain("brief toast");
    await vi.advanceTimersByTimeAsync(1500);
    await t.settle();
    expect(t.view.frame()).not.toContain("brief toast");
    expect(t.view.frame()).toContain("failed toast");
    t.config.set((c) => ({ ...c, toasts: { ...c.toasts, stickyErrors: false } }));
    showToast(t.app, { tone: "danger", text: "second failure" });
    await t.settle();
    expect(t.view.frame()).toContain("second failure");
    await vi.advanceTimersByTimeAsync(1500);
    await t.settle();
    expect(t.view.frame()).not.toContain("second failure");
  });

  it("runs its action when clicked, then closes", async () => {
    const t = await mount();
    const ran: (string | undefined)[] = [];
    t.actions.register({ id: "jobs.open", title: "x", run: (argument) => void ran.push(argument) });
    showToast(t.app, { text: "open it", actionId: "jobs.open", argument: "job-7" });
    await t.settle();
    await t.view.user.press(t.view.getByText(/open it/u));
    expect(ran).toEqual(["job-7"]);
    await t.settle();
    expect(t.view.frame()).not.toContain("open it");
  });

  it("reaches a toast's button from the keyboard", async () => {
    const t = await mount();
    const ran: (string | undefined)[] = [];
    t.actions.register({ id: "jobs.open", title: "x", run: (argument) => void ran.push(argument) });
    showToast(t.app, {
      text: "pick one",
      buttons: [{ label: "Open it", actionId: "jobs.open", argument: "job-9" }],
    });
    await t.settle();
    await showFocus(t.view.user);
    await t.view.user.keyboard("{Tab}{Tab}{Enter}");
    await t.settle();
    expect(ran).toEqual(["job-9"]);
  });

  it("runs only a package's own command from its toast, and any action from a core one", async () => {
    const t = await mount();
    const ran: string[] = [];
    for (const id of ["session.dirs.add", "approval.allowAlways", "plugin.command.demo.go"])
      t.actions.register({ id, title: "x", run: () => void ran.push(id) });
    const own = { text: "own toast", actionId: "plugin.command.demo.go" };
    const foreign = { text: "foreign toast", actionId: "session.dirs.add" };
    const buttons = {
      text: "button toast",
      buttons: [{ label: "Allow", actionId: "approval.allowAlways" }],
    };
    for (const request of [foreign, buttons, own])
      await t.actions.run("toast.show", withOrigin(JSON.stringify(request), "demo"));
    await t.settle();
    await t.view.user.press(t.view.getByText(/foreign toast/u));
    await t.view.user.press(t.view.getByText(/button toast/u));
    expect(t.view.frame()).not.toContain("Allow");
    expect(ran).toEqual([]);
    await t.view.user.press(t.view.getByText(/own toast/u));
    expect(ran).toEqual(["plugin.command.demo.go"]);
    showToast(t.app, { text: "core toast", actionId: "session.dirs.add" });
    await t.settle();
    await t.view.user.press(t.view.getByText(/core toast/u));
    expect(ran).toEqual(["plugin.command.demo.go", "session.dirs.add"]);
  });

  it("says so when text was copied, in the settings' words, and not when the text is empty", async () => {
    const t = await mountWith(copyProbe, { toasts: { copied: "Got it" } });
    await t.view.user.press(t.view.getByText("copy-me"));
    await t.settle();
    expect(t.view.frame()).toContain("Got it");
    expect(t.view.frame()).toContain("\u2715");
    await t.view.unmount();
    const quiet = await mountWith(copyProbe, { toasts: { copied: "" } });
    await quiet.view.user.press(quiet.view.getByText("copy-me"));
    await quiet.settle();
    expect(quiet.view.frame()).not.toContain("\u2715");
  });

  it("announces a background job that ends, and not a cancelled one", async () => {
    const t = await mount();
    let seq = 0;
    t.emit({ type: "session.opened", sessionId: "s", seq: ++seq, title: "Work" });
    t.client.switchSession("s");
    t.emit({ type: "job.updated", sessionId: "s", seq: ++seq, job: job("running", null) });
    await t.settle();
    expect(t.view.frame()).not.toContain("pnpm test");
    t.emit({ type: "job.updated", sessionId: "s", seq: ++seq, job: job("exited", 2) });
    await t.settle();
    expect(t.view.frame()).toContain("Job failed: pnpm test");
    t.emit({
      type: "job.updated",
      sessionId: "s",
      seq: ++seq,
      job: { ...job("running", null), id: "job-2", label: "stopped by hand" },
    });
    t.emit({
      type: "job.updated",
      sessionId: "s",
      seq: ++seq,
      job: { ...job("cancelled", null), id: "job-2", label: "stopped by hand" },
    });
    await t.settle();
    expect(t.view.frame()).not.toContain("stopped by hand");
  });

  it("reads a request from a package button's JSON", () => {
    expect(parseToast("plain words")).toEqual({ text: "plain words" });
    expect(parseToast('{"text":"hi","tone":"warning","durationMs":0}')).toEqual({
      text: "hi",
      tone: "warning",
      durationMs: 0,
    });
    expect(parseToast('{"tone":"warning"}')).toBeUndefined();
    expect(parseToast("{not json")).toBeUndefined();
  });
});

describe("toast countdown bar", () => {
  const bar = "\u2581";
  async function shown(settings: Record<string, Record<string, unknown>>) {
    mounted = await mountFeature(toastsFeature, ["toasts"], {
      settings: { ...settings, toasts: { durationMs: 120_000, ...settings["toasts"] } },
      columns: 100,
      rows: 20,
    });
    showToast(mounted.app, { text: "timed toast" });
    await mounted.settle();
    expect(mounted.view.frame()).toContain("timed toast");
    return mounted.view.frame();
  }

  it("draws a bar for a toast that times out", async () => {
    expect(await shown({ toasts: { countdown: true } })).toContain(bar);
  });

  it.each([
    ["reduced motion", { progress: { reduceMotion: true } }],
    ["the setting off", { toasts: { countdown: false } }],
    ["a toast that stays", { toasts: { durationMs: 0 } }],
  ])("draws none with %s", async (_name, settings) => {
    expect(await shown(settings)).not.toContain(bar);
  });
});

describe("a notice and a screen reader", () => {
  it("reads as its words, without its icon and close glyph", async () => {
    const t = await mount();
    showToast(t.app, { text: "Turn stopped." });
    await t.settle();
    expect(t.view.getByRole("alert").name).toBe("Turn stopped.");
  });
});
