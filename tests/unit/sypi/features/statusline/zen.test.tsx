import { homedir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { mountShell } from "../../shell/testing.tsx";

/** Stand-ins for the segments other features publish. */
const published: Feature = {
  id: "published",
  install: ({ slots }) => {
    slots.declare("statusline.segment.git", () => "\u2387 main \u00b12");
    slots.declare("statusline.segment.context", () => "ctx 42%");
    return () => undefined;
  },
};

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const start = async (
  columns: number,
  rows: number,
  settings: Record<string, Record<string, unknown>> = { ui: { mode: "zen" } },
) => {
  mounted = await mountShell([statusline, published], settings, { columns, rows });
  mounted.app.set((state) => ({
    ...state,
    runtime: {
      profile: "Default",
      workspace: `${homedir()}/work/app`,
      model: "acme/fast-1",
      effort: "high",
    },
  }));
  await mounted.settle();
  return mounted.view.frame().split("\n");
};

const zen = (settings: Record<string, unknown>) => ({
  ui: { mode: "zen" },
  statusline: { left: "model,workspace", center: "", right: "git,context", ...settings },
});

describe("zen status line", () => {
  it("is one dim row: left group, then the right group at the edge, in the lists' order", async () => {
    const lines = await start(110, 34, zen({}));
    const row = lines.at(-1) ?? "";
    expect(row).toContain("fast-1");
    expect(row).toContain("~/work/app");
    expect(row).toContain("\u2387 main \u00b12  \u00b7  ctx 42%");
    expect(row.indexOf("fast-1")).toBeLessThan(row.indexOf("~/work/app"));
    expect(row.indexOf("~/work/app")).toBeLessThan(row.indexOf("main"));
    expect(row.trimEnd().endsWith("ctx 42%")).toBe(true);
    expect(lines.filter((line) => line.includes("~/work/app"))).toHaveLength(1);
  });

  it("drops the lowest-priority segment first as the window narrows, keeping the model", async () => {
    const wide = (await start(110, 34, zen({}))).at(-1) ?? "";
    await mounted?.stop();
    const narrow = (await start(40, 40, zen({}))).at(-1) ?? "";
    expect(wide).toContain("ctx 42%");
    expect(narrow).not.toContain("ctx 42%");
    expect(narrow).toContain("fast-1");
    expect(narrow.trim().length).toBeLessThanOrEqual(38);
  });

  it("follows statusline.priority: the segment listed last goes first", async () => {
    const row = (await start(50, 34, zen({ priority: "context,git,workspace" }))).at(-1) ?? "";
    expect(row).not.toContain("~/work/app");
    expect(row).toContain("ctx 42%");
  });

  it("reads the same left, centre and right lists as Full: a changed list changes the row", async () => {
    const row =
      (await start(110, 34, zen({ left: "context", center: "git", right: "workspace" }))).at(-1) ??
      "";
    expect(row).toMatch(/ctx 42%.*main.*~\/work\/app/u);
    expect(row).not.toContain("fast-1");
  });

  it("shows the separator style, and a custom separator when the style is custom", async () => {
    const style = (await start(110, 34, zen({ separatorStyle: "pipe" }))).at(-1) ?? "";
    expect(style).toContain("fast-1 (high) \u2502");
    await mounted?.stop();
    const own = (await start(110, 34, zen({ separator: " | " }))).at(-1) ?? "";
    expect(own).toContain("fast-1 (high) | ~/work/app");
  });

  it("shows segment icons", async () => {
    const row = (await start(110, 34, zen({ segmentIcons: "workspace=>>" }))).at(-1) ?? "";
    expect(row).toContain(">> ~/work/app");
  });

  it("draws a solid rule across the gap when gap is rule, and the omp preset always does", async () => {
    const blank = (await start(110, 34, zen({}))).at(-1) ?? "";
    expect(blank).not.toContain("\u2500");
    await mounted?.stop();
    const rule = (await start(110, 34, zen({ gap: "rule" }))).at(-1) ?? "";
    expect(rule).toMatch(/~\/work\/app \u2500+ .*ctx 42%/u);
    await mounted?.stop();
    const omp = (await start(110, 34, zen({ preset: "omp" }))).at(-1) ?? "";
    expect(omp).toContain("\u2500\u2500\u2500");
    expect(omp).toContain("\ue0b1");
  });

  it("shows a package's segment where unlisted says, and not when hidden or pluginStatus is off", async () => {
    const add = () =>
      mounted?.slots.register({
        slot: "statusline.segment.weather",
        owner: "plugin:demo",
        op: { kind: "add" },
        render: () => "sunny",
      });
    const first = await start(110, 34, zen({}));
    expect(first.at(-1)).not.toContain("sunny");
    add();
    await mounted?.settle();
    expect(mounted?.view.frame().split("\n").at(-1)).toMatch(/ctx 42%  \u00b7  sunny/u);
    await mounted?.stop();
    await start(110, 34, zen({ unlisted: "left" }));
    add();
    await mounted?.settle();
    expect(mounted?.view.frame().split("\n").at(-1)).toMatch(/sunny  \u00b7  .*fast-1/u);
    for (const hide of [{ unlisted: "hidden" }, { pluginStatus: false }]) {
      await mounted?.stop();
      await start(110, 34, zen(hide));
      add();
      await mounted?.settle();
      expect(mounted?.view.frame()).not.toContain("sunny");
    }
  });

  it("does not show a package segment that is Full-only", async () => {
    await start(110, 34, zen({}));
    mounted?.slots.register({
      slot: "statusline.segment.weather",
      owner: "plugin:demo",
      op: { kind: "add" },
      mode: "full",
      render: () => "sunny",
    });
    await mounted?.settle();
    expect(mounted?.view.frame()).not.toContain("sunny");
  });
});
