import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createImageIntake } from "../../../../apps/sypi/src/features/images/intake.ts";
import { withImages } from "../../../../apps/sypi/src/features/images/control.ts";
import { createQuitControl } from "../../../../apps/sypi/src/features/quit/model.ts";
import type * as Describing from "../../../../apps/sypi/src/runtime/describe-approvals.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { samplePng } from "../../../../apps/sypi/src/testing/fixture/png.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { handClock } from "../testing/hand-clock.ts";
import { scene, type WindowOptions } from "./reconnect-fixture.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const LOST = "Lost the connection";
const AGAIN = "lost again";
const BACK = "Reconnected";
const OVER = "Could not reconnect";

/** How many of the readers for undescribed permission requests are still at work. */
const readers = vi.hoisted(() => ({ live: 0 }));
vi.mock("../../../../apps/sypi/src/runtime/describe-approvals.ts", async (original) => {
  const real = await original<typeof Describing>();
  return {
    ...real,
    approvalDescriber: (...args: Parameters<typeof real.approvalDescriber>) => {
      const describer = real.approvalDescriber(...args);
      let live = true;
      readers.live++;
      return {
        ...describer,
        stop() {
          if (live) readers.live--;
          live = false;
          describer.stop();
        },
      };
    },
  };
});

async function atWork(options: WindowOptions = {}) {
  const runtime = await scene();
  const hands = handClock();
  const a = await runtime.window({ ...options, hands });
  await a.ask("first of A");
  return {
    runtime,
    hands,
    a,
    said: (text: string) => a.texts().split(text).length - 1,
    lost: async () => {
      await eventually(() => expect(a.texts()).toContain(LOST));
      await hands.settled();
    },
  };
}

describe("a runtime that is gone again right after each return", () => {
  /** A window whose line breaks as soon as it is back, `breaks` times. */
  async function breaking(breaks: number) {
    const window = await atWork();
    const { a, hands } = window;
    let left = breaks;
    a.session.onAttach?.(() => {
      if (left-- <= 0) return;
      a.line.cut();
      void hands.during(eventually(() => expect(a.client.get().lost).toBe(true)));
    });
    a.line.cut();
    await window.lost();
    return window;
  }

  it("is tried after growing pauses and given up after ten minutes, with few words", async () => {
    const { hands, a, said } = await breaking(Number.POSITIVE_INFINITY);
    await hands.pass(20 * SECOND);
    expect(a.tries()).toBe(5);
    expect(a.client.get().reconnect).toEqual({ state: "waiting", seconds: 10 });
    await hands.pass(11 * MINUTE);
    expect(a.tries()).toBeLessThan(30);
    expect([said(LOST), said(BACK), said(AGAIN), said(OVER)]).toEqual([1, 1, 1, 1]);
    expect(a.texts()).toContain("soon after it was back");
    expect([a.client.get().reconnect, hands.timers()]).toEqual([{ state: "ended" }, 0]);
  });

  it("says once that it is back for good, when the connection has held for a minute", async () => {
    const { hands, a, said } = await breaking(3);
    await hands.pass(20 * SECOND);
    expect(a.tries()).toBe(4);
    expect([a.client.get().reconnect, said(BACK)]).toEqual([undefined, 1]);
    await hands.pass(MINUTE);
    expect([said(LOST), said(AGAIN), said(BACK), hands.timers()]).toEqual([1, 1, 2, 0]);
    // A loss after that is a new one: short pauses and a notice of its own.
    a.line.cut();
    await eventually(() => expect(said(LOST)).toBe(2));
    await hands.settled();
    expect(a.tries()).toBe(5);
  });
});

describe("a credential the runtime refuses", () => {
  async function refusing() {
    const window = await atWork();
    const path = window.runtime.credential();
    const right = readFileSync(path, "utf8");
    const store = (token: string) => writeFileSync(path, token);
    store(`${"a".repeat(43)}\n`);
    window.a.line.cut();
    await window.lost();
    return { ...window, store, right };
  }

  it("is tried three times, then the tries end with that reason", async () => {
    const { hands, a, said, store, right } = await refusing();
    await hands.pass(2 * SECOND);
    expect([a.tries(), said(OVER)]).toEqual([2, 0]);
    await hands.pass(MINUTE);
    expect([a.tries(), said(OVER), hands.timers()]).toEqual([3, 1, 0]);
    expect(a.texts()).toContain("refused the same credential 3 times");
    store(right);
    a.session.reconnecting?.tryNow();
    await hands.settled();
    await a.reconnected();
  });

  it("is counted anew when the file has changed", async () => {
    const { hands, a, said, store, right } = await refusing();
    await hands.pass(2 * SECOND);
    store(`${"b".repeat(43)}\n`);
    await hands.pass(5 * SECOND);
    expect([a.tries(), said(OVER)]).toEqual([4, 0]);
    store(right);
    await hands.pass(8 * SECOND);
    await a.reconnected();
    expect(said(OVER)).toBe(0);
  });

  it("is not taken for refused while a relay stands whose runtime is away", async () => {
    const { hands, a, said, lost } = await atWork();
    a.line.away(true);
    a.line.cut();
    await lost();
    await hands.pass(MINUTE);
    expect([a.tries(), said(OVER)]).toEqual([7, 0]);
    a.line.away(false);
    await hands.pass(30 * SECOND);
    await a.reconnected();
  });
});

it("does not take a connected window for lost because an older try ends late", async () => {
  const gates: (() => void)[] = [];
  const { hands, a } = await atWork({
    connected: () => new Promise<void>((open) => void gates.push(open)),
  });
  a.line.cut();
  await eventually(() => expect(gates).toHaveLength(1));
  await hands.pass(6 * SECOND, false);
  a.session.reconnecting?.tryNow();
  await eventually(() => expect(gates).toHaveLength(2));
  const [first, second] = gates;
  first?.();
  await eventually(() => expect(a.client.get().lost).toBe(true));
  second?.();
  await hands.settled();
  await a.reconnected();
  expect([a.client.get().lost, a.client.get().reconnect]).toEqual([false, undefined]);
});

describe("quitting while the line breaks", () => {
  it.each(["stop", "continue"] as const)("leaves on '%s' and tries no more", async (answer) => {
    const { runtime, hands, a } = await atWork();
    const release = runtime.hold();
    expect(await a.control.send("long work")).toMatchObject({ ok: true });
    let gone = false;
    const quit = createQuitControl(
      a.session.exit,
      () => {
        gone = true;
        void a.session.reconnecting?.stop();
      },
      () => false,
      () => 5_000,
    );
    await quit.request();
    expect(quit.ui.get().dialog).toBe("quit");
    a.line.lose("requests");
    const answered = quit.answer(answer);
    a.line.cut();
    await answered;
    expect([gone, quit.ui.get().error]).toEqual([true, ""]);
    await hands.pass(MINUTE);
    expect([a.tries(), hands.timers()]).toEqual([0, 0]);
    release();
  });

  it("goes on trying in a window that stayed because the runtime was too slow", async () => {
    const { hands, a, said, lost } = await atWork();
    a.line.lose("requests");
    void a.session.exit.quit("stop");
    a.line.cut();
    await lost();
    await hands.settled();
    await a.reconnected();
    expect([said(LOST), said(BACK)]).toEqual([1, 1]);
  });
});

it("leaves no reader of permission requests behind when a try fails late", async () => {
  const before = readers.live;
  const { hands, a, said } = await atWork();
  expect(readers.live).toBe(before + 1);
  a.line.lacks("client.session.open");
  a.line.cut();
  await eventually(() => expect(said(OVER)).toBe(1));
  await hands.settled();
  expect(readers.live).toBe(before);
});

it("keeps an attached image and its text over several tries and sends them once", async () => {
  const { runtime, hands, a, lost } = await atWork();
  const config = createStore(testConfig({ images: { unknownVision: "send" } }));
  const intake = createImageIntake({ config, source: { read: () => Promise.reject(new Error()) } });
  const control = withImages(a.session.control, {
    client: a.client,
    config,
    intake,
    model: () => Promise.resolve({ model: "eyes", vision: true }),
  });
  const image = samplePng(8, 8);
  await intake.attachBytes(a.id, "chart.png", image);
  a.client.setDraft(a.id, "what is this?");
  const waiting = () => (intake.drafts.get()[a.id] ?? []).map(({ name }) => name);
  await a.line.down();
  await lost();
  await hands.pass(10 * SECOND);
  expect(await control.send("what is this?")).toMatchObject({ ok: false });
  await hands.pass(20 * SECOND);
  expect([a.tries() > 4, waiting()]).toEqual([true, ["chart.png"]]);
  expect(a.client.get().ui[a.id]?.draft).toBe("what is this?");
  await a.line.up();
  await hands.pass(30 * SECOND);
  await a.reconnected();
  expect(waiting()).toEqual(["chart.png"]);
  expect(await control.send("what is this?")).toMatchObject({ ok: true });
  await eventually(() => expect(a.texts()).toContain("answer 2"));
  expect(runtime.requests).toHaveLength(2);
  expect(runtime.requests[1]).toContain(Buffer.from(image).toString("base64"));
  expect(waiting()).toEqual([]);
});
