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
  settings: Record<string, Record<string, unknown>> = { ui: { mode: "minimal" } },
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

const minimal = (settings: Record<string, unknown>) => ({
  ui: { mode: "minimal" },
  statusline: settings,
});

describe("minimal status line", () => {
  it("is one dim row: model, folder under ~, branch and changes, context", async () => {
    const lines = await start(110, 34);
    const row = lines.at(-1) ?? "";
    expect(row).toContain("fast-1");
    expect(row).toContain("high");
    expect(row).toContain("~/work/app");
    expect(row).toContain("\u2387 main \u00b12  \u00b7  ctx 42%");
    expect(row.indexOf("fast-1")).toBeLessThan(row.indexOf("~/work/app"));
    expect(row.indexOf("~/work/app")).toBeLessThan(row.indexOf("main"));
    expect(row.indexOf("main")).toBeLessThan(row.indexOf("ctx 42%"));
    expect(lines.filter((line) => line.includes("~/work/app"))).toHaveLength(1);
  });

  it("drops segments from the right as the window narrows", async () => {
    const wide = (await start(110, 34)).at(-1) ?? "";
    await mounted?.stop();
    const narrow = (await start(40, 40)).at(-1) ?? "";
    expect(wide).toContain("ctx 42%");
    expect(narrow).not.toContain("ctx 42%");
    expect(narrow).toContain("fast-1");
    expect(narrow.trim().length).toBeLessThanOrEqual(38);
  });

  it("leaves the Full bar as it was", async () => {
    const lines = await start(110, 34, { ui: { mode: "full" } });
    expect(lines.join("\n")).toContain("fast-1");
    // Full keeps its own separators; the minimal row joins model and workspace with a dot.
    expect(lines.at(-1)).not.toContain("fast-1 (high)  \u00b7  ~/work/app");
  });

  it("keeps its own segment list over Full's lists, and the dot separator", async () => {
    const row = (await start(110, 34, minimal({ left: "theme", right: "run" }))).at(-1) ?? "";
    expect(row).toContain("fast-1 (high)  \u00b7  ~/work/app");
    expect(row).not.toContain("idle");
  });

  it("minimalSegments sets the row's segments and order", async () => {
    const row = (await start(110, 34, minimal({ minimalSegments: "context,model" }))).at(-1) ?? "";
    expect(row).toContain("ctx 42%  \u00b7");
    expect(row).not.toContain("~/work/app");
    expect(row.indexOf("ctx 42%")).toBeLessThan(row.indexOf("fast-1"));
  });

  it("an empty minimalSegments follows Full's left, centre and right lists", async () => {
    const row =
      (
        await start(
          110,
          34,
          minimal({ minimalSegments: "", left: "run", center: "context", right: "workspace" }),
        )
      ).at(-1) ?? "";
    expect(row).toContain("idle  \u00b7  ctx 42%  \u00b7  ~/work/app");
    expect(row).not.toContain("fast-1");
  });

  it("shows the separator style, and minimalSeparator wins over it", async () => {
    const style =
      (await start(110, 34, minimal({ minimalSeparator: "", separatorStyle: "pipe" }))).at(-1) ??
      "";
    expect(style).toContain("fast-1 (high) \u2502");
    await mounted?.stop();
    const own =
      (await start(110, 34, minimal({ minimalSeparator: " | ", separatorStyle: "pipe" }))).at(-1) ??
      "";
    expect(own).toContain("fast-1 (high)  |  ~/work/app");
  });

  it("shows segment icons", async () => {
    const row = (await start(110, 34, minimal({ segmentIcons: "workspace=>>" }))).at(-1) ?? "";
    expect(row).toContain(">> ~/work/app");
  });

  it("shows a package's segment where unlisted says, and not when hidden", async () => {
    const add = () =>
      mounted?.slots.register({
        slot: "statusline.segment.weather",
        owner: "plugin:demo",
        op: { kind: "add" },
        render: () => "sunny",
      });
    const first = await start(110, 34);
    expect(first.at(-1)).not.toContain("sunny");
    add();
    await mounted?.settle();
    expect(mounted?.view.frame().split("\n").at(-1)).toMatch(/ctx 42%  \u00b7  sunny/u);
    await mounted?.stop();
    await start(110, 34, minimal({ unlisted: "left" }));
    add();
    await mounted?.settle();
    expect(mounted?.view.frame().split("\n").at(-1)).toMatch(/sunny  \u00b7  .*fast-1/u);
    await mounted?.stop();
    await start(110, 34, minimal({ unlisted: "hidden" }));
    add();
    await mounted?.settle();
    expect(mounted?.view.frame()).not.toContain("sunny");
  });

  it("does not show a package segment that is Full-only", async () => {
    await start(110, 34);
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

  it("leaves the Full bar unchanged by the minimal settings", async () => {
    const lines = await start(110, 34, {
      ui: { mode: "full" },
      statusline: { minimalSegments: "context", minimalSeparator: " ~ " },
    });
    expect(lines.join("\n")).toContain("fast-1");
    expect(lines.at(-1)).not.toContain(" ~ ");
  });
});
