import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { statusline } from "./index.tsx";
import { shortenPath } from "./segments.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}, columns = 100) {
  mounted = await mountFeature(statusline, ["statusline"], { settings, columns });
  return mounted;
}
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("status line", () => {
  it("draws the segments in the configured order", async () => {
    const { view } = await mount({ statusline: { left: "theme,profile", right: "workspace" } });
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
    const t = await mount({ statusline: { left: "theme,profile", right: "", chips: true } });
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

  it("leaves the profile to the header by default and repeats it when the setting asks", async () => {
    const { view, config, settle } = await mount();
    expect(view.frame()).not.toContain("Default");
    config.set(configWith({ statusline: { left: "runtime,profile,workspace,model" } }));
    await settle();
    expect(view.frame()).toContain("Default");
  });

  it("a segment left out of the settings is hidden, and applying settings redraws live", async () => {
    const { view, config, settle } = await mount({
      statusline: { left: "runtime,profile,workspace" },
    });
    expect(view.frame()).toContain("Default");
    config.set(configWith({ statusline: { left: "runtime,workspace" } }));
    await settle();
    expect(view.frame()).not.toContain("Default");
    expect(view.frame()).toContain("/work/project");
  });

  it("a plugin contribution to a segment slot appears, and removing it hides the segment", async () => {
    const { view, slots, settle } = await mount({ statusline: { right: "run,theme,x" } });
    expect(view.frame()).not.toContain("from-plugin");
    const result = slots.register({
      slot: "statusline.segment.x",
      owner: "plugin:demo",
      op: { kind: "add" },
      render: (() => "from-plugin") as never,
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
    const { view, slots, config, settle } = await mount({ statusline: { right: "run" } });
    slots.register({
      slot: "statusline.segment.weather",
      owner: "plugin:demo",
      op: { kind: "add" },
      render: (() => "sunny") as never,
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
      { statusline: { priority: "theme,workspace,profile,runtime,run" } },
      40,
    );
    expect(view.frame()).toContain("Synthryn Dark");
    expect(view.frame()).not.toContain("runtime");
  });

  it("shortens a long workspace path from the left", () => {
    expect(shortenPath("/a/b/c/project", 12, "…")).toBe("…/c/project");
    expect(shortenPath("/short", 14, "…")).toBe("/short");
    expect(shortenPath("/verylongfoldername", 8, "…")).toBe("…dername");
  });
});
