import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import type { FeatureContext } from "../../../../../apps/sypi/src/features/feature.ts";
import {
  schemeFromColorFgBg,
  systemScheme,
} from "../../../../../apps/sypi/src/features/theme-scheme/detect.ts";
import { themeSchemeFeature } from "../../../../../apps/sypi/src/features/theme-scheme/index.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { ColorScheme } from "../../../../../apps/sypi/src/theme/tokens.ts";
import { diagnostics } from "../../../../../apps/sypi/src/diagnostics.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const catalog = buildCatalog(builtinThemes());
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function open(scheme: Record<string, unknown>, initial: ColorScheme | undefined, polls = false) {
  let current = initial;
  const config = createStore(testConfig({ theme: scheme }));
  const app = createAppStore({ themeId: "synthryn", runtime: undefined });
  const feature = themeSchemeFeature({
    catalog,
    source: () => Promise.resolve(current),
    polls,
    pollMs: 1000,
  });
  const parts: ReactElement<{ onScheme: (scheme: ColorScheme | undefined) => void }>[] = [];
  const slots = {
    register: (part: { render: () => (typeof parts)[number] }) => {
      parts.push(part.render());
      return { ok: true, registration: { dispose: () => undefined } };
    },
  };
  stops.push(feature.install({ app, config, slots } as unknown as FeatureContext));
  return {
    terminal: (next: ColorScheme | undefined) => parts[0]?.props.onScheme(next),
    app,
    config,
    set: (next: ColorScheme) => void (current = next),
  };
}

describe("theme follows light/dark", () => {
  it("shows the light theme in light mode and the dark theme in dark mode", async () => {
    const light = open({ auto: true, dark: "nord", light: "daylight" }, "light");
    await eventually(() => expect(light.app.get().themeId).toBe("daylight"));
    const dark = open({ auto: true, dark: "nord", light: "daylight" }, "dark");
    await eventually(() => expect(dark.app.get().themeId).toBe("nord"));
  });

  it("leaves the chosen theme alone while off, and returns to it when turned off", async () => {
    const off = open({ auto: false, light: "daylight" }, "light");
    await Promise.resolve();
    expect(off.app.get().themeId).toBe("synthryn");

    const on = open({ auto: true, light: "daylight" }, "light");
    await eventually(() => expect(on.app.get().themeId).toBe("daylight"));
    on.config.set(testConfig({ theme: { auto: false } }));
    expect(on.app.get().themeId).toBe(testConfig().theme.id);
  });

  it("follows a change of appearance while the app runs, polling the source", async () => {
    vi.useFakeTimers();
    const live = open({ auto: true, dark: "nord", light: "daylight" }, "light", true);
    await vi.advanceTimersByTimeAsync(10);
    expect(live.app.get().themeId).toBe("daylight");
    live.set("dark");
    await vi.advanceTimersByTimeAsync(1100);
    expect(live.app.get().themeId).toBe("nord");
  });

  it("follows the terminal's own answer over the system's, and each change of it", async () => {
    vi.useFakeTimers();
    const live = open({ auto: true, dark: "nord", light: "daylight" }, "dark", true);
    await vi.advanceTimersByTimeAsync(10);
    expect(live.app.get().themeId).toBe("nord");
    live.terminal("light");
    expect(live.app.get().themeId).toBe("daylight");
    await vi.advanceTimersByTimeAsync(5000);
    expect(live.app.get().themeId).toBe("daylight");
    live.terminal("dark");
    expect(live.app.get().themeId).toBe("nord");
  });

  it("keeps following the system when the terminal gives no answer", async () => {
    vi.useFakeTimers();
    const live = open({ auto: true, dark: "nord", light: "daylight" }, "light", true);
    live.terminal(undefined);
    await vi.advanceTimersByTimeAsync(10);
    live.set("dark");
    await vi.advanceTimersByTimeAsync(1100);
    expect(live.app.get().themeId).toBe("nord");
  });

  it("keeps a chosen theme while off, and uses the terminal's answer once turned on", () => {
    const off = open({ auto: false, light: "daylight" }, undefined);
    off.terminal("light");
    expect(off.app.get().themeId).toBe("synthryn");
    off.config.set(testConfig({ theme: { auto: true, light: "daylight" } }));
    expect(off.app.get().themeId).toBe("daylight");
  });

  it("keeps the current theme when the setting names a theme that does not exist", async () => {
    const report = vi.spyOn(diagnostics, "report").mockImplementation(() => undefined);
    const bad = open({ auto: true, light: "no-such-theme" }, "light");
    await eventually(() => expect(report).toHaveBeenCalledOnce());
    expect(bad.app.get().themeId).toBe("synthryn");
  });
});

describe("scheme detection", () => {
  it("reads light and dark backgrounds from COLORFGBG", () => {
    expect(schemeFromColorFgBg("0;15")).toBe("light");
    expect(schemeFromColorFgBg("15;0")).toBe("dark");
    expect(schemeFromColorFgBg("15;default;0")).toBe("dark");
    expect(schemeFromColorFgBg("0;7")).toBe("light");
    expect(schemeFromColorFgBg("nonsense")).toBeUndefined();
    expect(schemeFromColorFgBg(undefined)).toBeUndefined();
  });

  it("polls only where the system appearance can change, and reads COLORFGBG once elsewhere", async () => {
    expect(systemScheme("darwin", {}).polls).toBe(true);
    const linux = systemScheme("linux", { COLORFGBG: "0;15" });
    expect(linux.polls).toBe(false);
    expect(await linux.source()).toBe("light");
    expect(await systemScheme("linux", {}).source()).toBeUndefined();
  });
});
