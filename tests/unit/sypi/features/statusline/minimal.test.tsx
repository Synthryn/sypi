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

const start = async (columns: number, rows: number, settings = { ui: { mode: "minimal" } }) => {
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

describe("minimal status line", () => {
  it("is one dim row: model, folder under ~, branch and changes, context", async () => {
    const lines = await start(110, 34);
    const row = lines.at(-1) ?? "";
    expect(row).toContain("fast-1");
    expect(row).toContain("high");
    expect(row).toContain("~/work/app");
    expect(row).toContain("\u2387 main \u00b12 \u00b7 ctx 42%");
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
    expect(lines.at(-1)).not.toContain("~/work/app");
  });
});
