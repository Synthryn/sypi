import { afterEach, expect, it } from "vitest";
import { NOON, rig, scopeOf } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};

it("the request hook publishes the enabled segments and nothing else", async () => {
  const box = make({ segments: ["git", "clock"] });
  await box.hook();
  expect(box.text("git")).toBe("⎇ main ±3");
  expect(box.text("clock")).toBe("{time:24}");
  expect(box.count("battery") + box.count("load") + box.count("focus")).toBe(0);
});

it("hidden segments run nothing: no program is read and no view is published", async () => {
  const box = make({ segments: [] });
  await box.hook();
  await box.hook();
  expect(box.reads).toEqual({ git: 0, battery: 0, versions: 0, load: 0 });
  expect(box.published).toHaveLength(0);
});

it("the battery is off by default, and read at most once a minute when on", async () => {
  const off = make();
  await off.hook();
  expect(off.reads.battery).toBe(0);
  const on = make({ segments: ["battery"], refreshSeconds: 5 });
  await on.hook();
  expect(on.text("battery")).toBe("bat 15%");
  on.advance(30_000);
  await on.hook();
  expect(on.reads.battery).toBe(1);
  on.advance(31_000);
  await on.hook();
  expect(on.reads.battery).toBe(2);
});

it("git is read no more often than refreshSeconds and versions every ten minutes", async () => {
  const box = make({ segments: ["git", "versions"], refreshSeconds: 20 });
  await box.hook();
  box.advance(10_000);
  await box.hook();
  expect(box.reads.git).toBe(1);
  box.advance(11_000);
  await box.hook();
  expect(box.reads.git).toBe(2);
  expect(box.reads.versions).toBe(1);
  expect(box.text("versions")).toBe("node 22.1.0 · py 3.12.2");
});

it("the clock is published once as a template the host keeps current: no republish as time passes", async () => {
  const box = make({ segments: ["clock"] });
  await box.hook();
  box.advance(20_000);
  await box.hook();
  box.advance(60_000);
  await box.hook();
  expect(box.count("clock")).toBe(1);
  expect(box.text("clock")).toBe("{time:24}");
});

it("usage adds up per session: cost, tokens and the short model name", async () => {
  const box = make({ segments: ["cost", "model"] });
  await box.usage({ id: "a", input: 1000, output: 500, costUsd: 0.1 });
  await box.usage({ id: "b", input: 1000, output: 500, costUsd: 0.15 });
  await box.usage({ id: "b", input: 1000, output: 500, costUsd: 0.15 });
  expect(box.text("cost")).toBe("$0.25 · 3.0k tok");
  expect(box.text("model")).toBe("sonnet-5-5");
});

it("tones can be turned off", async () => {
  const box = make({ segments: ["git"], tones: false });
  await box.hook();
  expect(box.rootKind("git")).toBe("text");
  const toned = make({ segments: ["git"] });
  await toned.hook();
  expect(toned.rootKind("git")).toBe("badges");
});

it("focus starts, counts down, finishes, and stops - with no timer", async () => {
  const box = make({ segments: ["focus"], focusMinutes: 25 });
  expect(box.text("focus")).toBe("");
  expect((await box.styles.focusCommand("occ", scopeOf(), "start 10")).status).toBe(
    "Focus started for 10 min.",
  );
  expect(box.text("focus")).toBe(`focus {left:${NOON + 10 * 60_000}}`);
  box.advance(4 * 60_000 + 1000);
  await box.hook();
  expect(box.text("focus")).toBe(`focus {left:${NOON + 10 * 60_000}}`);
  box.advance(6 * 60_000);
  await box.hook();
  expect(box.text("focus")).toBe("focus done");
  expect((await box.styles.focusCommand("occ", scopeOf(), "stop")).status).toBe("Focus stopped.");
  expect(box.text("focus")).toBe("");
  expect((await box.styles.focusCommand("occ", scopeOf(), "stop")).status).toBe(
    "No focus session was running.",
  );
  await box.styles.focusCommand("occ", scopeOf(), "");
  expect(box.text("focus")).toBe(`focus {left:${NOON + 35 * 60_000 + 1000}}`);
  await expect(box.styles.focusCommand("occ", scopeOf(), "start 0")).rejects.toThrow("Use /focus");
  expect(box.text("focus")).toBe("focus 25m");
  await expect(box.styles.focusCommand("occ", scopeOf(), "start 0")).rejects.toThrow(
    "Use /focus-timer",
  );
  box.advance(25 * 60_000 + 11 * 60_000);
  await box.hook();
  expect(box.text("focus")).toBe("");
});

it("focus is per session", async () => {
  const box = make({ segments: ["focus"] });
  await box.styles.focusCommand("occ", scopeOf("a"), "start 5");
  await box.hook("b");
  expect(box.text("focus")).toBe(`focus {left:${NOON + 5 * 60_000}}`);
  expect(box.focus.state("b", 0).kind).toBe("idle");
});

it("/status-style shows every preset with live previews, and presses start and stop focus", async () => {
  const box = make();
  await box.styles.command("occ", scopeOf(), "");
  const panel = box.panel();
  for (const name of ["Minimal", "Developer", "Full", "Powerline-like"])
    expect(panel).toContain(name);
  expect(panel).toContain("⎇ main ±3");
  expect(panel).toContain("bat 15%");
  await box.press("focus:start");
  expect(box.panel()).toContain("Focus started for 25 min.");
  await box.press("focus:stop");
  expect(box.panel()).toContain("Focus stopped.");
  await expect(box.styles.command("occ", scopeOf(), "x")).rejects.toThrow("Use /status-style");
});

it("applying a preset writes the layout through the approved workspace write and turns its segments on", async () => {
  const box = make({ segments: [] });
  await box.press("apply:powerline");
  expect(box.writes).toHaveLength(1);
  expect(box.writes[0]).toMatchObject({
    kind: "workspace.write",
    expectedDigest: null,
  });
  expect(box.settings()).toContain('left = "runtime,workspace,status-styles.git"');
  expect(box.settings()).toContain("chips = true");
  expect(box.text("clock")).toBe("{time:24}");
  expect(box.text("git")).toBe("⎇ main ±3");
  expect(box.text("battery")).toBe("");
  await box.press("apply:minimal");
  expect(box.writes[1]).toMatchObject({
    expectedDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
  });
  expect(box.text("git")).toBe("");
  expect(box.text("clock")).toBe("");
});

it("a declined write changes nothing", async () => {
  const box = make({ segments: [] }, { approve: false });
  await box.press("apply:full");
  expect(box.panel()).toContain("Not applied");
  expect(box.text("clock")).toBe("");
  expect(box.reads.battery).toBe(1); // only the panel's live preview read it
  await box.hook();
  expect(box.text("battery")).toBe("");
});

it("Use package settings drops the preset's segment choice", async () => {
  const box = make({ segments: ["git"] });
  await box.press("apply:minimal");
  await box.hook();
  expect(box.text("git")).toBe("");
  await box.press("reset");
  expect(box.text("git")).toBe("⎇ main ±3");
});
