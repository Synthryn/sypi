import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { focusCommand } from "../../../../../apps/sypi/src/features/statusline/focus.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { shortenPath } from "../../../../../apps/sypi/src/features/statusline/segments.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { privacyIndicator } from "../../../../../apps/sypi/src/features/private/index.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}, columns = 100) {
  mounted = await mountFeature(statusline, ["statusline"], {
    settings,
    columns,
  });
  return mounted;
}
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("status line preset", () => {
  it("a preset replaces the left and right lists, and custom leaves them alone", async () => {
    const t = await mount({
      statusline: { left: "theme", right: "profile", preset: "minimal" },
    });
    expect(t.view.frame()).toContain("/work/project");
    expect(t.view.frame()).not.toContain("Synthryn Dark");
    t.config.set(
      configWith({
        statusline: { left: "theme", right: "profile", preset: "custom" },
      }),
    );
    await t.settle();
    expect(t.view.frame()).toContain("Synthryn Dark");
    expect(t.view.frame()).not.toContain("/work/project");
  });
});

describe("status line", () => {
  it("draws the segments in the configured order", async () => {
    const { view } = await mount({
      statusline: { left: "theme,profile", right: "workspace" },
    });
    const frame = view.frame();
    const at = (word: string) => frame.indexOf(word);
    const [theme, profile, workspace] = [
      at("Synthryn Dark"),
      at("Default"),
      at("/work/project"),
    ] as [number, number, number];
    expect(theme).toBeGreaterThanOrEqual(0);
    expect(profile).toBeGreaterThan(theme);
    expect(workspace).toBeGreaterThan(profile);
    expect(frame).not.toContain("runtime");
  });

  it("is quiet text joined by the separator, and draws each segment as its own chip when asked", async () => {
    const t = await mount({
      statusline: { left: "theme,profile", right: "", chips: true },
    });
    const row = () =>
      t.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Default")) ?? "";
    expect(row()).not.toContain("\u00b7");
    t.config.set(configWith({ statusline: { left: "theme,profile", right: "" } }));
    await t.settle();
    expect(row()).toContain("\u00b7");
  });

  it("shows the profile at the end of the bar by default, and drops it when the setting leaves it out", async () => {
    const { view, config, settle } = await mount();
    expect(view.frame()).toContain("Default");
    config.set(configWith({ statusline: { right: "model" } }));
    await settle();
    expect(view.frame()).not.toContain("Default");
  });

  it("a segment left out of the settings is hidden, and applying settings redraws live", async () => {
    const { view, config, settle } = await mount({
      statusline: { left: "runtime,profile,workspace" },
    });
    expect(view.frame()).toContain("Default");
    config.set(configWith({ statusline: { left: "runtime,workspace", right: "model" } }));
    await settle();
    expect(view.frame()).not.toContain("Default");
    expect(view.frame()).toContain("/work/project");
  });

  it("a plugin contribution to a segment slot appears, and removing it hides the segment", async () => {
    const { view, slots, settle } = await mount({
      statusline: { right: "run,theme,x" },
    });
    expect(view.frame()).not.toContain("from-plugin");
    const result = slots.register({
      slot: "statusline.segment.x",
      owner: "plugin:demo",
      op: { kind: "add" },
      render: () => "from-plugin",
    });
    await settle();
    expect(result.ok).toBe(true);
    expect(view.frame()).toContain("from-plugin");
    slots.register({
      slot: "statusline.segment.theme",
      owner: "plugin:demo",
      op: { kind: "remove" },
    });
    await settle();
    expect(view.frame()).not.toContain("Synthryn Dark");
  });

  it("a plugin segment no group lists follows the unlisted setting", async () => {
    const { view, slots, config, settle } = await mount({
      statusline: { right: "run" },
    });
    slots.register({
      slot: "statusline.segment.weather",
      owner: "plugin:demo",
      op: { kind: "add" },
      render: () => "sunny",
    });
    await settle();
    expect(view.frame()).toContain("sunny");
    config.set(configWith({ statusline: { right: "run", unlisted: "hidden" } }));
    await settle();
    expect(view.frame()).not.toContain("sunny");
  });

  it("shows the run state of the active session", async () => {
    const { view, emit, client, settle } = await mount();
    expect(view.frame()).toContain("idle");
    client.switchSession("s1");
    emit({ type: "run.started", sessionId: "s1", seq: 1, runId: "r1" });
    await settle();
    expect(view.frame()).toContain("running");
  });

  it("at 32 columns the lowest-priority segments drop first", async () => {
    const { view } = await mount({}, 32);
    const frame = view.frame();
    expect(frame).toContain("runtime");
    expect(frame).toContain("idle");
    expect(frame).not.toContain("Synthryn Dark");
    expect(frame).not.toContain("/work/project");
  });

  it("the priority setting decides what survives", async () => {
    const { view } = await mount(
      { statusline: { right: "theme,profile", priority: "theme,workspace,profile,runtime,run" } },
      40,
    );
    expect(view.frame()).toContain("Synthryn Dark");
    expect(view.frame()).not.toContain("runtime");
  });

  it("shortens a long workspace path in the middle, keeping its root and last folders", () => {
    expect(shortenPath("/a/b/c/project", 12, "…")).toBe("/a/…/project");
    expect(shortenPath("~/code/work/app/src/features", 24, "…")).toBe("~/…/app/src/features");
    expect(shortenPath("~/code/work/app/src/features", 17, "…")).toBe("~/…/src/features");
    expect(shortenPath("/Users/me/verylongfoldername", 16, "…")).toBe("…ylongfoldername");
    expect(shortenPath("/Users/verylongname", 14, "…")).toBe("…/verylongname");
    expect(shortenPath("/short", 14, "…")).toBe("/short");
    expect(shortenPath("/verylongfoldername", 8, "…")).toBe("…dername");
  });
});

describe("status line press", () => {
  it("a segment with an installed action is a button that runs it; others stay text", async () => {
    const t = await mount({
      statusline: { left: "workspace,theme", right: "model" },
    });
    const ran: string[] = [];
    t.actions.register({
      id: "explorer.open",
      title: "Files",
      run: () => void ran.push("files"),
    });
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: /work\/project/u }));
    expect(ran).toEqual(["files"]);
    expect(t.view.queryByRole("button", { name: /Synthryn/u })).toBeNull();
  });

  it("the folder opens the projects picker when it is installed, ahead of the file tree", async () => {
    const t = await mount({ statusline: { left: "workspace", right: "" } });
    const ran: string[] = [];
    t.actions.register({
      id: "explorer.open",
      title: "Files",
      run: () => void ran.push("files"),
    });
    t.actions.register({
      id: "projects.open",
      title: "Projects",
      run: () => void ran.push("pick"),
    });
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: /work\/project/u }));
    expect(ran).toEqual(["pick"]);
  });

  it("a render can name its own action", async () => {
    const t = await mount({ statusline: { left: "weather", right: "run" } });
    const ran: string[] = [];
    t.actions.register({
      id: "weather.open",
      title: "w",
      run: () => void ran.push("w"),
    });
    t.slots.register({
      slot: "statusline.segment.weather",
      owner: "plugin:demo",
      op: { kind: "add" },
      render: () => ({
        text: "sunny",
        tone: "neutral",
        action: "weather.open",
      }),
    });
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "sunny" }));
    expect(ran).toEqual(["w"]);
  });
});

describe("status line styling", () => {
  it("draws a centre group between the left and right groups", async () => {
    const { view } = await mount({
      statusline: { left: "theme", center: "profile", right: "run" },
    });
    const frame = view.frame();
    expect(frame.indexOf("Default")).toBeGreaterThan(frame.indexOf("Synthryn Dark"));
    expect(frame.indexOf("idle")).toBeGreaterThan(frame.indexOf("Default"));
  });

  it("changing the density, an icon or a colour redraws live", async () => {
    const { view, config, settle } = await mount({
      statusline: { left: "theme", right: "" },
    });
    const row = () =>
      view
        .frame()
        .split("\n")
        .find((l) => l.includes("Synthryn")) ?? "";
    const base = row().indexOf("Synthryn");
    config.set(
      configWith({
        statusline: { left: "theme", right: "", density: "spacious" },
      }),
    );
    await settle();
    expect(row().indexOf("Synthryn")).toBe(base + 1);
    config.set(
      configWith({
        statusline: {
          left: "theme",
          right: "",
          segmentIcons: "theme=✦",
          segmentTones: "theme=accent",
        },
      }),
    );
    await settle();
    expect(row()).toContain("✦ Synthryn Dark");
  });

  it("below the narrow width the narrow lists replace the wide ones", async () => {
    const wide = {
      left: "theme",
      right: "run",
      narrowLeft: "run",
      narrowBelow: 60,
    };
    const phone = await mount({ statusline: wide }, 45);
    expect(phone.view.frame()).not.toContain("Synthryn Dark");
    expect(phone.view.frame()).toContain("idle");
    await phone.view.unmount();
    const desk = await mount({ statusline: wide }, 100);
    expect(desk.view.frame()).toContain("Synthryn Dark");
  });

  it("the clock is 12-hour by default and follows turns.clock", async () => {
    const t = await mount({ statusline: { left: "clock", right: "" } });
    expect(t.view.frame()).toMatch(/\b\d{1,2}:\d{2} (AM|PM)/u);
    t.config.set(
      configWith({
        statusline: { left: "clock", right: "" },
        turns: { clock: "24h" },
      }),
    );
    await t.settle();
    expect(t.view.frame()).toMatch(/\b\d{2}:\d{2}\b/u);
    expect(t.view.frame()).not.toMatch(/AM|PM/u);
  });

  it("the focus timer shows minutes left and is started and stopped by its command", async () => {
    const t = await mount({ statusline: { left: "focus", right: "run" } });
    expect(t.view.frame()).not.toContain("focus");
    expect(focusCommand("start 12", 25, Date.now())).toMatchObject({
      ok: true,
    });
    await t.settle();
    expect(t.view.frame()).toContain("focus 12m");
    expect(focusCommand("start 400", 25, Date.now())).toMatchObject({
      ok: false,
    });
    focusCommand("stop", 25, Date.now());
    await t.settle();
    expect(t.view.frame()).not.toContain("focus");
  });

  it("pads each end of the bar by the density in whole columns", async () => {
    const t = await mount({
      statusline: { left: "theme", right: "", density: "comfortable" },
    });
    const lead = () =>
      /^ */u.exec(
        t.view
          .frame()
          .split("\n")
          .find((line) => line.includes("Synthryn")) ?? "",
      )?.[0].length;
    expect(lead()).toBe(2);
    t.config.set(
      configWith({
        statusline: { left: "theme", right: "", density: "compact" },
      }),
    );
    await t.settle();
    expect(lead()).toBe(1);
  });
});

const withPrivacy: Feature = {
  id: "statusline-with-privacy",
  install(context) {
    const stops = [statusline.install(context), privacyIndicator.install(context)];
    return () => {
      for (const stop of stops) stop();
    };
  },
};

describe("private and offline notice", () => {
  it("stays on a phone-width status line while lower-ranked segments drop", async () => {
    mounted = await mountFeature(withPrivacy, ["statusline"], {
      settings: { privacy: { offline: true } },
      columns: 45,
    });
    const frame = mounted.view.frame();
    expect(frame).toContain("offline");
    // The bar really is crowded at this width: the default right group does not all fit.
    expect(frame).not.toContain("Synthryn Dark");
  });

  it("says local only while neither private nor offline, and the flags replace it", async () => {
    mounted = await mountFeature(withPrivacy, ["statusline"], { columns: 200 });
    expect(mounted.view.frame()).toContain("local only");
    await mounted.view.unmount();
    mounted = await mountFeature(withPrivacy, ["statusline"], {
      settings: { privacy: { offline: true } },
      columns: 200,
    });
    expect(mounted.view.frame()).toContain("offline");
    expect(mounted.view.frame()).not.toContain("local only");
  });

  it("says private only of a session that the private run erases", async () => {
    mounted = await mountFeature(withPrivacy, ["statusline"], {
      settings: { session: { private: true } },
      columns: 200,
    });
    const { app, client, view, settle } = mounted;
    client.switchSession("mine");
    app.set((state) => ({ ...state, erasedAtEnd: ["mine"] }));
    await settle();
    expect(view.frame()).toMatch(/(?<!not )private/);
    app.set((state) => ({ ...state, erasedAtEnd: ["another"] }));
    await settle();
    expect(view.frame()).toContain("not private");
  });
});
