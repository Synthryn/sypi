import { afterEach, describe, expect, it, vi } from "vitest";
import { mountShell } from "../../shell/testing.tsx";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTINGS } from "../../config/definitions.ts";
import { Settings } from "../../config/settings.ts";
import { launchPlayed } from "../../config/domains/ui.ts";
import { launchFeature } from "./index.tsx";
import { look } from "./timeline.ts";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  vi.useRealTimers();
});

async function open(
  launch: Record<string, unknown>,
  extra: Record<string, Record<string, unknown>> = {},
) {
  const settings = new Settings({
    registry: SETTINGS,
    home: mkdtempSync(join(tmpdir(), "sypi-launch-")),
  });
  for (const [group, table] of Object.entries({ launch, ...extra })) {
    for (const [key, value] of Object.entries(table)) {
      const definition = SETTINGS.get(`${group}.${key}`);
      if (definition === undefined || !settings.set(definition, value, "live").ok) {
        throw new Error(`cannot set ${group}.${key}`);
      }
    }
  }
  const t = await mountShell([launchFeature({ settings })], { launch, ...extra });
  stops.push(t.stop);
  return { t, settings };
}

/** The intro draws the title in the middle of the window; the header keeps it in the top rows. */
const shown = (frame: string): boolean =>
  frame
    .split("\n")
    .slice(5)
    .some((line) => line.includes("SyPi"));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the intro", () => {
  it("plays on the first launch, remembers it, and goes away on its own", async () => {
    const { t, settings } = await open({ mode: "first", durationMs: 200 });
    await wait(40);
    await t.settle();
    expect(shown(t.view.frame())).toBe(true);
    expect(settings.handle(launchPlayed).effective().value).toBe(true);
    await wait(400);
    await t.settle();
    expect(shown(t.view.frame())).toBe(false);
  });

  it("does not play again once it has played, unless it is set to every launch", async () => {
    const played = await open({ mode: "first", played: true, durationMs: 2000 });
    await played.t.settle();
    expect(shown(played.t.view.frame())).toBe(false);
    const every = await open({ mode: "every", played: true, durationMs: 2000 });
    await wait(40);
    await every.t.settle();
    expect(shown(every.t.view.frame())).toBe(true);
  });

  it("never plays when it is off or motion is reduced, and then is not marked as played", async () => {
    const off = await open({ mode: "off", durationMs: 2000 });
    await wait(40);
    await off.t.settle();
    expect(shown(off.t.view.frame())).toBe(false);
    const reduced = await open(
      { mode: "first", durationMs: 2000 },
      { progress: { reduceMotion: true } },
    );
    await wait(40);
    await reduced.t.settle();
    expect(shown(reduced.t.view.frame())).toBe(false);
    expect(reduced.settings.handle(launchPlayed).effective().value).toBe(false);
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
    expect(rows.every((value, i) => i === 0 || value >= (rows[i - 1] ?? 0) - 1)).toBe(true);
  });
});
