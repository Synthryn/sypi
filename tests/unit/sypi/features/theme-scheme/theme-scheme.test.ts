import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { setPollFocus } from "../../../../../apps/sypi/src/state/frame.ts";
import type { FeatureContext } from "../../../../../apps/sypi/src/features/feature.ts";
import {
  schemeFromColorFgBg,
  systemScheme,
} from "../../../../../apps/sypi/src/features/theme-scheme/detect.ts";
import { themeSchemeFeature } from "../../../../../apps/sypi/src/features/theme-scheme/index.ts";
import { buildCatalog, type ThemeCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import type { TerminalColors } from "../../../../../apps/sypi/src/theme/terminal.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { ColorScheme, ThemeSpec } from "../../../../../apps/sypi/src/theme/tokens.ts";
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

function open(
  scheme: Record<string, unknown>,
  initial: ColorScheme | undefined,
  polls = false,
  themes: ThemeCatalog = catalog,
) {
  let current = initial;
  const config = createStore(testConfig({ theme: scheme }));
  const app = createAppStore({ themeId: "synthryn", runtime: undefined });
  const feature = themeSchemeFeature({
    catalog: themes,
    source: () => Promise.resolve(current),
    polls,
    pollMs: 1000,
  });
  const parts: ReactElement<{
    onScheme: (scheme: ColorScheme | undefined) => void;
    onAsk: (ask: () => Promise<TerminalColors | null>) => void;
  }>[] = [];
  const slots = {
    register: (part: { render: () => (typeof parts)[number] }) => {
      parts.push(part.render());
      return { ok: true, registration: { dispose: () => undefined } };
    },
  };
  stops.push(feature.install({ app, config, slots } as unknown as FeatureContext));
  return {
    terminal: (next: ColorScheme | undefined) => parts[0]?.props.onScheme(next),
    ask: (answer: () => Promise<TerminalColors | null>) => parts[0]?.props.onAsk(answer),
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

  it("rests while the terminal is unfocused, and looks once when focus returns", async () => {
    vi.useFakeTimers();
    const live = open({ auto: true, dark: "nord", light: "daylight" }, "light", true);
    await vi.advanceTimersByTimeAsync(10);
    try {
      setPollFocus(false);
      live.set("dark");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(live.app.get().themeId).toBe("daylight");
    } finally {
      setPollFocus(true);
    }
    await vi.advanceTimersByTimeAsync(10);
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

const colors = (background: string | null): TerminalColors => ({
  foreground: "#e0e0e0",
  background,
  palette: null,
});

const canvases = (specs: readonly ThemeSpec[]) => specs.map((spec) => spec.colors?.canvas);

const show = (view: ReturnType<typeof open>, themeId: string) =>
  view.app.set((state) => ({ ...state, themeId }));

describe("the Terminal theme", () => {
  const recording = () => {
    const specs: ThemeSpec[] = [];
    return {
      specs,
      themes: { ...catalog, replaceBuiltin: (spec: ThemeSpec) => void specs.push(spec) },
    };
  };

  it("asks the terminal only once the theme shows, and again when the terminal changes", async () => {
    const { specs, themes } = recording();
    const view = open({ auto: false }, undefined, false, themes);
    let background = "#101820";
    let asks = 0;
    view.ask(() => {
      asks++;
      return Promise.resolve(colors(background));
    });
    expect(asks).toBe(0);
    show(view, "terminal");
    await eventually(() => expect(canvases(specs)).toEqual(["#101820"]));
    background = "#fdf6e3";
    view.terminal("light");
    await eventually(() => expect(canvases(specs)).toEqual(["#101820", "#fdf6e3"]));
  });

  it("drops an answer that a newer one overtook, and keeps the last when none comes", async () => {
    const { specs, themes } = recording();
    const view = open({ auto: false }, undefined, false, themes);
    show(view, "terminal");
    const answers: ((colors: TerminalColors | null) => void)[] = [];
    view.ask(() => new Promise((resolve) => answers.push(resolve)));
    view.terminal("light");
    expect(answers).toHaveLength(2);
    answers[1]?.(colors("#fdf6e3"));
    await eventually(() => expect(canvases(specs)).toEqual(["#fdf6e3"]));
    answers[0]?.(colors("#101820"));
    view.terminal("dark");
    answers[2]?.(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(canvases(specs)).toEqual(["#fdf6e3"]);
  });
});
