import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import { mountShell } from "../../shell/testing.tsx";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { launchPlayed } from "../../../../../apps/sypi/src/config/domains/ui.ts";
import { launchFeature } from "../../../../../apps/sypi/src/features/launch/index.tsx";
import { look } from "../../../../../apps/sypi/src/features/launch/timeline.ts";
import { onFrame } from "../../../../../apps/sypi/src/state/frame.ts";

const stops: (() => Promise<void>)[] = [];
const homes: string[] = [];
/** The animation clock stands still until a test moves it, so a slow machine cannot end the intro. */
let ahead = 0;
const frozenAt = performance.now();
beforeEach(() => {
  ahead = 0;
  vi.spyOn(performance, "now").mockImplementation(() => frozenAt + ahead);
});
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function open(
  launch: Record<string, unknown>,
  extra: Record<string, Record<string, unknown>> = {},
) {
  const home = mkdtempSync(join(tmpdir(), "sypi-launch-"));
  homes.push(home);
  const settings = new Settings({ registry: SETTINGS, home });
  for (const [group, table] of Object.entries({ launch, onboarding: { done: true }, ...extra })) {
    for (const [key, value] of Object.entries(table)) {
      const definition = SETTINGS.get(`${group}.${key}`);
      if (definition === undefined || !settings.set(definition, value, "live").ok) {
        throw new Error(`cannot set ${group}.${key}`);
      }
    }
  }
  const t = await mountShell([launchFeature({ settings })], {
    launch,
    onboarding: { done: true },
    ...extra,
  });
  stops.push(t.stop);
  return { t, settings };
}

/** The intro draws the title in the middle of the window; the header keeps it in the top rows. */
const shown = (frame: string): boolean =>
  frame
    .split("\n")
    .slice(5)
    .some((line) => line.includes("SyPi"));

const gone = (t: { settle: () => Promise<unknown>; view: { frame: () => string } }) =>
  eventually(async () => {
    await t.settle();
    expect(shown(t.view.frame())).toBe(false);
  });

describe("the intro", () => {
  it("plays on the first launch, remembers it, and goes away on its own", async () => {
    const { t, settings } = await open({ mode: "first", durationMs: 6000 });
    await t.settle();
    expect(shown(t.view.frame())).toBe(true);
    expect(settings.handle(launchPlayed).effective().value).toBe(true);
    ahead = 60_000;
    await gone(t);
  });

  it("follows the motion length: 0 never shows it, 200 keeps it up twice as long", async () => {
    const off = await open({ mode: "first", durationMs: 6000 }, { ui: { motionScale: 0 } });
    await off.t.settle();
    expect(shown(off.t.view.frame())).toBe(false);
    const slow = await open({ mode: "first", durationMs: 2000 }, { ui: { motionScale: 200 } });
    await slow.t.settle();
    ahead = 3000;
    // The intro's step is already queued, so it has run by the time this frame job does.
    await new Promise<void>((done) => void onFrame(done));
    await slow.t.settle();
    expect(shown(slow.t.view.frame())).toBe(true);
    ahead = 4500;
    await gone(slow.t);
  });

  it("does not play again once it has played, unless it is set to every launch", async () => {
    const played = await open({ mode: "first", played: true, durationMs: 2000 });
    await played.t.settle();
    expect(shown(played.t.view.frame())).toBe(false);
    const every = await open({ mode: "every", played: true, durationMs: 2000 });
    await every.t.settle();
    expect(shown(every.t.view.frame())).toBe(true);
  });

  it("never plays when it is off or motion is reduced, and then is not marked as played", async () => {
    const off = await open({ mode: "off", durationMs: 2000 });
    await off.t.settle();
    expect(shown(off.t.view.frame())).toBe(false);
    const reduced = await open(
      { mode: "first", durationMs: 2000 },
      { progress: { reduceMotion: true } },
    );
    await reduced.t.settle();
    expect(shown(reduced.t.view.frame())).toBe(false);
    expect(reduced.settings.handle(launchPlayed).effective().value).toBe(false);
  });

  it("waits while the first-run onboarding is to do: the welcome shows the mark, so it counts as played", async () => {
    const pending = await open(
      { mode: "first", durationMs: 2000 },
      { onboarding: { done: false } },
    );
    await pending.t.settle();
    expect(shown(pending.t.view.frame())).toBe(false);
    expect(pending.settings.handle(launchPlayed).effective().value).toBe(true);
  });
});

describe("the intro's timeline", () => {
  it("dims the app, springs the mark in, brings the title up and leaves with nothing drawn", () => {
    const start = look(0, 6);
    expect([start.scrim, start.markRows, start.titleOpacity]).toEqual([0, 0, 0]);
    const middle = look(0.5, 6);
    expect(middle.scrim).toBeGreaterThan(0.8);
    expect(middle.markRows).toBeGreaterThanOrEqual(6);
    expect(middle.titleRise).toBe(0);
    expect(middle.titleOpacity).toBeGreaterThan(0.9);
    const end = look(1, 6);
    expect([end.scrim, end.markRows, end.titleOpacity]).toEqual([0, 0, 0]);
  });

  it("grows the mark in steps, never shrinking before the exit", () => {
    const rows = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7].map((p) => look(p, 6).markRows);
    expect(rows).toHaveLength(7);
    expect(rows.every((value, i) => i === 0 || value >= (rows[i - 1] ?? 0) - 1)).toBe(true);
  });
});
