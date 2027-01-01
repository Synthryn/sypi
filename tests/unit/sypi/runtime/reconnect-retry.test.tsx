import { chmodSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keyBindings } from "../../../../apps/sypi/src/actions/defaults.ts";
import { confirmFoldersTrusted } from "../../../../apps/sypi/src/config/trust.ts";
import { createNarrator } from "../../../../apps/sypi/src/features/linear/narrator.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { handClock } from "../testing/hand-clock.ts";
import { barOf } from "./reconnect-bar.tsx";
import { saved, scene, type WindowOptions } from "./reconnect-fixture.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const LOST = "Lost the connection";
const BACK = "Reconnected";
const OVER = "Could not reconnect";

interface Places {
  readonly workspace: string;
  readonly credential: string;
  /** Makes the runtime one that does not know a request. */
  readonly lacks: (method: string) => void;
}

/** A window that was at work in its session, its status line, and the clock it tries again by. */
async function atWork(options: WindowOptions = {}) {
  const runtime = await scene();
  const hands = handClock();
  const a = await runtime.window({ ...options, hands });
  await a.ask("first of A");
  const bar = await barOf(a);
  return {
    runtime,
    hands,
    a,
    bar,
    /** How often the transcript says `text`. */
    said: (text: string) => a.texts().split(text).length - 1,
    /** Until the window noticed the loss and its first try has failed. */
    lost: async () => {
      await eventually(() => expect(a.texts()).toContain(LOST));
      await hands.settled();
    },
  };
}

describe("a window whose runtime is out of reach", () => {
  it.each([
    { down: 5, next: 2, tries: 4 },
    { down: 60, next: 30, tries: 8 },
  ])("comes back by itself after $down s", async ({ down, next, tries }) => {
    const { runtime, hands, a, bar, said, lost } = await atWork();
    await a.line.down();
    await lost();
    a.client.setDraft(a.id, "not sent yet");
    const shown: number[] = [];
    let last = a.client.get().reconnect;
    a.client.subscribe(() => {
      const now = a.client.get().reconnect;
      if (now !== last && now !== undefined) shown.push(hands.now());
      last = now;
    });
    await hands.pass(down * SECOND);
    expect(await bar.text()).toMatch(
      new RegExp(`reconnecting, next try in ${next} s, Alt\\+Shift\\+R tries now`, "u"),
    );
    expect(await a.control.send("into the void")).toMatchObject({ ok: false });
    await a.line.up();
    await hands.pass(next * SECOND);
    await a.reconnected();
    expect(a.tries()).toBe(tries);
    expect(await bar.text()).not.toContain("reconnecting");
    expect([said(LOST), said(BACK), said(OVER), said("restart SyPi")]).toEqual([1, 1, 0, 0]);
    expect(a.session.sessionId).toBe(a.id);
    expect(a.client.get().ui[a.id]?.draft).toBe("not sent yet");
    const gaps = shown.slice(1).map((at, index) => at - (shown[index] ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(SECOND);
    expect(hands.timers()).toBe(0);
    // The runtime got nothing meanwhile, and now what is sent once.
    expect(runtime.requests).toHaveLength(1);
    await a.ask("second of A");
    expect(runtime.requests).toHaveLength(2);
    expect(runtime.requests.at(-1)).not.toContain("into the void");
  });

  it("counts down in the status line, in few words on a phone", async () => {
    const { hands, a, bar, lost } = await atWork();
    const phone = await barOf(a, 45);
    await a.line.down();
    await lost();
    await hands.pass(7 * SECOND);
    expect(await bar.text()).toContain("next try in 8 s");
    expect(await phone.text()).toContain("retry in 8 s, Alt+Shift+R");
    await hands.pass(3 * SECOND);
    expect(await bar.text()).toContain("next try in 5 s");
  });

  it("sends a message that was on its way exactly once, after several tries", async () => {
    const { runtime, hands, a, lost } = await atWork();
    a.line.lose("replies");
    const sending = a.control.send("in flight");
    await eventually(() => expect(runtime.requests).toHaveLength(2));
    await a.line.down();
    expect(await sending).toMatchObject({ ok: false });
    await lost();
    await hands.pass(10 * SECOND);
    a.line.cut();
    await a.line.up();
    await hands.pass(5 * SECOND);
    await a.reconnected();
    expect(await a.control.send("in flight")).toMatchObject({ ok: true });
    await eventually(() => expect(a.texts()).toContain("answer 2"));
    await eventually(async () => expect(await saved(a.control)).toEqual({ [a.id]: "4" }));
    expect(runtime.requests).toHaveLength(2);
  });

  it("tries at once when the machine wakes up, and does not give up over the night", async () => {
    const { hands, a, said, lost } = await atWork();
    await a.line.down();
    await lost();
    await hands.pass(9 * MINUTE);
    const before = a.tries();
    hands.sleep(8 * 60 * MINUTE);
    await hands.pass(SECOND);
    expect(a.tries()).toBe(before + 1);
    // The series starts anew: short pauses, and another ten minutes.
    await hands.pass(7 * SECOND);
    expect(a.tries()).toBe(before + 4);
    await hands.pass(9 * MINUTE);
    expect(said(OVER)).toBe(0);
    await a.line.up();
    hands.sleep(60 * MINUTE);
    await hands.pass(SECOND);
    await a.reconnected();
    expect([said(LOST), said(BACK)]).toEqual([1, 1]);
  });

  it("is not held up by a clock that was set back", async () => {
    const { hands, a, said, lost } = await atWork();
    await a.line.down();
    await lost();
    await hands.pass(7 * SECOND);
    hands.sleep(-60 * MINUTE);
    await a.line.up();
    await hands.pass(9 * SECOND);
    await a.reconnected();
    expect(said(BACK)).toBe(1);
  });

  it("joins a runtime that was started again with another credential", async () => {
    const { runtime, hands, a, said } = await atWork();
    const first = readFileSync(runtime.credential(), "utf8");
    await runtime.restart(async () => {
      await eventually(() => expect(a.texts()).toContain(LOST));
      await hands.pass(SECOND);
    });
    expect(readFileSync(runtime.credential(), "utf8")).not.toBe(first);
    await hands.pass(2 * SECOND);
    await a.reconnected();
    await a.ask("second of A");
    expect(runtime.requests.at(-1)).toContain("first of A");
    expect([said(LOST), said(BACK)]).toEqual([1, 1]);
  });

  it("gives up a try nobody answers and goes on with the next", async () => {
    const { hands, a, said } = await atWork();
    a.line.cut();
    a.line.lose("requests");
    await eventually(() => expect(a.texts()).toContain(LOST));
    await eventually(() => expect(a.line.connections()).toBe(1));
    await hands.pass(29 * SECOND, false);
    expect(a.tries()).toBe(1);
    a.line.lose(undefined);
    await hands.pass(SECOND, false);
    await hands.pass(SECOND);
    await a.reconnected();
    expect(a.tries()).toBe(2);
    expect(a.line.connections()).toBe(1);
    expect([said(LOST), said(BACK)]).toEqual([1, 1]);
  });

  it("goes on when the line breaks again during a try, with no further notice", async () => {
    let breaks = 2;
    const broken: (() => Promise<void>)[] = [];
    const { hands, a, said, lost } = await atWork({
      connected: async () => {
        if (breaks-- > 0) for (const step of broken) await step();
      },
    });
    broken.push(async () => {
      a.line.cut();
      await eventually(() => expect(a.client.get().lost).toBe(true));
    });
    a.line.cut();
    await lost();
    await hands.pass(SECOND);
    expect(said(BACK)).toBe(0);
    await hands.pass(2 * SECOND);
    expect(a.tries()).toBe(3);
    expect([said(LOST), said(BACK)]).toEqual([1, 1]);
    await a.ask("second of A");
  });

  it("keeps a private window in its private session over several tries", async () => {
    const { runtime, hands, a, lost } = await atWork({ private: true });
    const b = await runtime.window();
    await b.ask("ordinary");
    await a.line.down();
    await lost();
    await hands.pass(20 * SECOND);
    await a.line.up();
    await hands.pass(10 * SECOND);
    await a.reconnected();
    await a.ask("another secret");
    expect(await saved(b.control)).toEqual({ [a.id]: "4 private", [b.id]: "2" });
    expect(b.texts()).not.toContain("secret");
    expect(await a.erase()).toMatchObject({ kept: false });
    expect(await saved(b.control)).toEqual({ [b.id]: "2" });
  });

  it("is heard twice in linear mode: when it is lost and when it is back", async () => {
    const { hands, a, lost } = await atWork();
    const narrate = createNarrator(() => testConfig({ appearance: { linear: true } }));
    const heard: string[] = [];
    const listen = () => void heard.push(...narrate(a.client.get()).map((line) => line.text));
    listen();
    a.client.subscribe(listen);
    await a.line.down();
    await lost();
    await hands.pass(40 * SECOND);
    await a.line.up();
    await hands.pass(30 * SECOND);
    await a.reconnected();
    a.client.flush();
    expect(heard).toEqual([expect.stringContaining(LOST), expect.stringContaining(BACK)]);
  });
});

describe("the key that tries now", () => {
  it("is Alt+Shift+R, tries during a pause, and does nothing while connected", async () => {
    const { hands, a, bar, lost } = await atWork();
    const keys = keyBindings(testConfig()).filter((binding) => binding.id === "app.reconnect");
    expect(keys).toEqual([{ id: "app.reconnect", title: "Reconnect now", keys: ["alt+shift+r"] }]);
    expect(await bar.tryNow()).toMatchObject({ ok: false });
    await a.line.down();
    await lost();
    await hands.pass(31 * SECOND);
    await a.line.up();
    expect(await bar.tryNow()).toMatchObject({ ok: true });
    await hands.settled();
    await a.reconnected();
    expect(a.session.sessionId).toBe(a.id);
  });

  it("still works after the window gave up, which it does after ten minutes", async () => {
    const { hands, a, bar, said, lost } = await atWork();
    await a.line.down();
    await lost();
    await hands.pass(9 * MINUTE);
    expect([said(OVER), said("restart SyPi")]).toEqual([0, 0]);
    await hands.pass(2 * MINUTE);
    expect([said(LOST), said(OVER), said("restart SyPi")]).toEqual([1, 1, 1]);
    expect(await bar.text()).toContain("connection lost, Alt+Shift+R tries again");
    expect(hands.timers()).toBe(0);
    await a.line.up();
    await hands.pass(60 * MINUTE);
    expect(said(BACK)).toBe(0);
    expect(await bar.tryNow()).toMatchObject({ ok: true });
    await hands.settled();
    await a.reconnected();
    expect(said(BACK)).toBe(1);
  });
});

describe("an error that another try cannot cure", () => {
  it.each([
    {
      what: "a session that cannot be opened here",
      says: "was not opened",
      cause: ({ lacks }: Places) => lacks("client.session.open"),
    },
    {
      what: "a folder that is gone",
      says: "no folder",
      cause: ({ workspace }: Places) => rmSync(workspace, { recursive: true }),
    },
    {
      what: "a credential others can read",
      says: "is open to other users",
      cause: ({ credential }: Places) => chmodSync(credential, 0o644),
    },
  ])("ends the tries at once: $what", async ({ says, cause }) => {
    const { runtime, hands, a, bar, said } = await atWork();
    a.client.setDraft(a.id, "not sent yet");
    cause({
      workspace: runtime.workspace,
      credential: runtime.credential(),
      lacks: a.line.lacks,
    });
    a.line.cut();
    await eventually(() => expect(a.texts()).toContain(OVER));
    expect(a.texts()).toContain(says);
    expect(await bar.text()).toContain("connection lost, Alt+Shift+R tries again");
    await hands.pass(60 * MINUTE);
    expect(a.tries()).toBe(1);
    expect([said(LOST), said(OVER), hands.timers()]).toEqual([1, 1, 0]);
    expect(a.client.get().ui[a.id]?.draft).toBe("not sent yet");
  });

  it("ends them for a folder that is no longer trusted, without asking the runtime", async () => {
    let home = "";
    const { runtime, hands, a } = await atWork({
      admit: () => confirmFoldersTrusted(true, home, [runtime.workspace]),
    });
    home = join(runtime.stateDirectory, "no-home");
    a.line.cut();
    await eventually(() => expect(a.texts()).toContain(OVER));
    expect(a.texts()).toContain("is not trusted");
    await hands.pass(60 * MINUTE);
    expect([a.tries(), hands.timers()]).toEqual([0, 0]);
  });
});

describe("leaving a window that is not connected", () => {
  it("ends the tries during a pause", async () => {
    const { hands, a, said, lost } = await atWork();
    await a.line.down();
    await lost();
    await hands.pass(5 * SECOND);
    const before = a.tries();
    await a.session.close();
    await a.line.up();
    expect(hands.timers()).toBe(0);
    await hands.pass(60 * MINUTE);
    expect([a.tries(), a.line.connections(), said(BACK), said(OVER)]).toEqual([before, 0, 0, 0]);
  });

  it("ends a try that is under way, with its connection", async () => {
    const { hands, a, said } = await atWork();
    a.line.cut();
    a.line.lose("requests");
    await eventually(() => expect(a.tries()).toBe(1));
    await eventually(() => expect(a.line.connections()).toBe(1));
    await a.session.close();
    await eventually(() => expect(a.line.connections()).toBe(0));
    await hands.pass(60 * MINUTE);
    expect([a.tries(), hands.timers(), said(BACK), said(OVER)]).toEqual([1, 0, 0, 0]);
  });

  it("goes on trying when quitting was refused because the line broke", async () => {
    const { hands, a, said } = await atWork();
    a.line.lose("requests");
    const quitting = a.session.exit.quit("continue");
    a.line.cut();
    await expect(quitting).rejects.toThrow("connection closed");
    await hands.settled();
    await a.reconnected();
    expect([said(LOST), said(BACK)]).toEqual([1, 1]);
  });
});
