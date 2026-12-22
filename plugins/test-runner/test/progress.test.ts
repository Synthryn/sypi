import { setImmediate, setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALC, GREEN, GROUPED, harness, makeWorkspace, SLOW, type Workspace } from "./helpers.ts";

let slow: Workspace;
beforeEach(() => {
  slow = makeWorkspace({ "slow.test.js": SLOW });
});
afterEach(() => {
  vi.useRealTimers();
  slow.remove();
});

/** The product's deadlines and progress ticks pass only when a test advances them. */
const fakeTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
/** Lets the run go on until `done`, one progress tick of fake time per real poll. */
const tickUntil = async (done: () => boolean, stepMs = 1000) => {
  while (!done()) {
    await vi.advanceTimersByTimeAsync(stepMs);
    // node:timers/promises stays real, so the child process gets time to report.
    await pause(10);
  }
};
const statuses = (app: ReturnType<typeof harness>) =>
  app.published.map((p) => (p.view.root.children[0] as { text: string }).text);
const release = (workspace: Workspace) => workspace.write("release", "");
/** Waits until the run has counted the two quick tests. */
const twoPassed = async (app: ReturnType<typeof harness>) => {
  for (;;) {
    await app.command("");
    if (app.panelText().includes("2 passed")) return;
    await pause(10);
  }
};

describe("a run that takes a while", () => {
  it("refreshes the panel with the tests finished so far, every progressSeconds", async () => {
    fakeTime();
    const app = harness(slow, { progressSeconds: 1 });
    const call = app.invoke({}, 100_000_000);
    const running = /Running node \(all tests\) for \d+ s: 2 passed, 0 failed/u;
    await tickUntil(
      () => app.published.length >= 2 && statuses(app).some((text) => running.test(text)),
    );
    release(slow);
    expect((await call)["passed"]).toBe(3);
    expect(app.published.length).toBeGreaterThanOrEqual(3);
    // The last publish is the finished run.
    expect(app.panelText()).toMatch(/^✓ node: 3 passed/u);
  }, 20_000);

  it("a longer progressSeconds means no refresh before the run ends, so no panel at all for the tool", async () => {
    fakeTime();
    const calm = harness(slow, { progressSeconds: 30 });
    const call = calm.invoke({});
    await tickUntil(() => vi.getTimerCount() > 0, 0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(calm.published).toHaveLength(0);
    release(slow);
    await call;
    expect(calm.published).toHaveLength(0);
  }, 20_000);

  it("a call that cannot wait long enough says the run is going and a second call waits for it", async () => {
    fakeTime();
    const app = harness(slow);
    let returned = false;
    const call = app.invoke({}, 4000).finally(() => (returned = true));
    await tickUntil(() => returned);
    const early = await call;
    expect(early["running"]).toBe(true);
    expect(early["summary"]).toMatch(/still going after \d+ s\. Call tests\.run again/u);
    release(slow);
    const second = await app.invoke({});
    expect([second["running"], second["passed"]]).toEqual([false, 3]);
  }, 20_000);

  it("refuses a different run while one is going", async () => {
    const app = harness(slow);
    const first = app.invoke({});
    const other = await app.invoke({ name: "one" });
    expect(other["summary"]).toMatch(/^Not run: A run is already going \(all tests\)/u);
    release(slow);
    expect((await first)["passed"]).toBe(3);
  }, 20_000);

  it("kills a run that outlives timeoutSeconds and says so", async () => {
    const app = harness(slow, { timeoutSeconds: 1 });
    const result = await app.invoke({});
    expect(result["ok"]).toBe(false);
    expect(result["summary"]).toMatch(/\(timed out\)$/u);
    expect(result["text"]).toContain("Timed out after 1 s");
    expect(result["meta"].exit).toBe("timed out");
  }, 20_000);

  it("stops when the call is cancelled", async () => {
    const app = harness(slow);
    const controller = new AbortController();
    const call = app.invoke({}, 600_000, controller.signal);
    // The fake host answers in microtasks, so the run is going after one turn.
    await setImmediate();
    controller.abort();
    const result = await call;
    expect(result["summary"]).toMatch(/\(stopped\)$/u);
    expect(app.store.last()?.cancelled).toBe(true);
  }, 20_000);
});

describe("progress counts", () => {
  it("count tests, not the suites that hold them", async () => {
    const grouped = makeWorkspace({ "g.test.js": GROUPED });
    try {
      fakeTime();
      const app = harness(grouped);
      const call = app.invoke({}, 100_000_000);
      await tickUntil(() =>
        statuses(app).some((text) => text.endsWith("2 passed, 0 failed, 0 skipped so far")),
      );
      release(grouped);
      expect((await call).passed).toBe(3);
      expect(
        statuses(app).some((text) => text.includes("3 passed, 0 failed, 0 skipped so far")),
      ).toBe(false);
    } finally {
      grouped.remove();
    }
  }, 20_000);
});

describe("the panel", () => {
  it("/tests waits within its deadline, then Refresh waits for the rest", async () => {
    fakeTime();
    const app = harness(slow);
    const command = app.command("all", 4000);
    await twoPassed(app);
    await vi.advanceTimersByTimeAsync(10_000);
    const started = await command;
    expect(started.status).toMatch(/^Running node \(all tests\); press Refresh/u);
    expect(app.panelText()).toMatch(/Running node.*2 passed/su);
    expect(app.panelText()).toContain("[Stop the run]");
    expect(app.panelText()).not.toContain("[Run all tests]");
    const refresh = app.press("refresh");
    release(slow);
    const refreshed = await refresh;
    expect(refreshed.status).toBe(
      "✓ node: 3 passed in " + /\d+\.\d+ s/u.exec(app.panelText())?.[0],
    );
    expect(app.panelText()).toContain("[Run all tests]");
  }, 20_000);

  it("Stop ends the run and the panel says so", async () => {
    fakeTime();
    const app = harness(slow);
    const command = app.command("all", 4000);
    await twoPassed(app);
    await vi.advanceTimersByTimeAsync(10_000);
    await command;
    const stopped = await app.press("stop");
    expect(stopped.status).toBe("Stopped the run.");
    expect(app.panelText()).toContain("✗ node: 2 passed");
    expect(app.panelText()).toContain("Stopped before it finished.");
  }, 20_000);

  it("shows the last run with failures and buttons to rerun them, a file or one test", async () => {
    const fail = makeWorkspace({ "calc.test.js": CALC, "green.test.js": GREEN });
    try {
      const app = harness(fail);
      await app.command("");
      expect(app.panelText()).toContain("Use /tests, then Run all tests");
      await app.press("run:all");
      const text = app.panelText();
      expect(text).toMatch(/^✗ node: 3 passed, 2 failed, 1 skipped in/u);
      expect(text).toContain("> Failed tests (2)");
      expect(text).toContain("> calc › subtracts wrongly");
      expect(text).toContain("[Run this test]");
      expect(text).toContain("[Run the 2 failed again]");
      expect(text).toContain("[Run calc.test.js]");
      const one = await app.press("run:test:1");
      expect(one.status).toMatch(/^✗ node: 1 failed in /u);
      expect(app.store.last()?.scope).toBe('the failed test "throws"');
      expect(app.store.last()?.tests).toHaveLength(1);
      await app.press("run:all");
      await app.press("run:file:0");
      expect(app.store.last()?.scope).toBe("file calc.test.js");
      await app.press("run:failed");
      expect(app.store.last()?.scope).toBe("the 2 failed tests");
      expect(app.panelText()).toContain("> Earlier runs");
    } finally {
      fail.remove();
    }
  }, 30_000);

  it("panelFailures, panelHistory and panelDetailLines change what is drawn", async () => {
    const fail = makeWorkspace({ "calc.test.js": CALC });
    try {
      const app = harness(fail, { panelFailures: 1, panelHistory: 1, panelDetailLines: 2 });
      await app.press("run:all");
      await app.press("run:all");
      await app.press("run:all");
      const text = app.panelText();
      expect(text).toContain("1 more failed tests not listed.");
      expect(text).toMatch(/… \d+ more lines/u);
      expect(text).not.toContain("  a: 1,");
      expect(text.match(/\d\d:\d\d:\d\d command|\d\d:\d\d:\d\d panel/gu)).toHaveLength(1);
      app.configure({ panelFailures: 8, panelHistory: 0, panelDetailLines: 20 });
      await app.press("refresh");
      expect(app.panelText()).toContain("  a: 1,");
      expect(app.panelText()).not.toContain("1 more failed tests not listed.");
      expect(app.panelText()).not.toContain("Earlier runs");
    } finally {
      fail.remove();
    }
  }, 30_000);
});
