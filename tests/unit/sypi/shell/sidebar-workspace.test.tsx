import { afterEach, expect, it } from "vitest";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { label, mountShell } from "./testing.tsx";

let mounted: { readonly stop: () => Promise<void> } | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

it("the sidebar foot names the workspace and its Settings button opens settings", async () => {
  const t = await mountShell(
    [sidebarsFeature],
    { header: { showSettings: false } },
    { columns: 140, rows: 30 },
  );
  mounted = t;
  t.app.set((state) => ({
    ...state,
    runtime: { profile: "Default", workspace: "/work/acme/api" },
  }));
  await t.settle();
  const frame = t.view.frame();
  expect(frame).toContain("api");
  expect(frame).toContain("/work/acme/api");
  let opened = 0;
  t.actions.provide({ id: "settings.open", title: "Settings", run: () => void (opened += 1) });
  await t.view.user.press(t.view.getByRole("button", { name: "Workspace settings" }));
  expect(opened).toBe(1);
});

/** The line is there on this row: plain, or joined by the section rule that meets it. */
const lined = (row: string, column: number): boolean => /[│┤]/u.test(row[column] ?? "");

it("never breaks the sidebar's right line at a section rule on cells", async () => {
  const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 30 });
  mounted = t;
  await t.settle();
  const rows = t.view.frame().split("\n");
  const edge = rows.findIndex((row) => row.includes("Panels"));
  const column = rows[edge]?.indexOf("│") ?? -1;
  expect(column).toBeGreaterThan(0);
  // Every row under the header keeps the line, the section rules' rows among them.
  const broken = rows.slice(2, -1).filter((row) => !lined(row, column));
  expect(broken).toEqual([]);
});

it("2.320: heads a plugin's page by its name, never its raw owner id", async () => {
  const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 30 });
  mounted = t;
  t.slots.register({
    slot: "transcript",
    owner: "plugin:stats.stats",
    op: { kind: "replace" },
    priority: 1000,
    render: label("PAGE"),
  });
  await t.settle();
  expect(t.view.frame()).toContain("Stats");
  expect(t.view.frame()).not.toContain("plugin:");
});

it("1.147: leaves a blank row between the last notification channel and the next rule", async () => {
  const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 60 });
  mounted = t;
  await t.settle();
  const rows = t.view.frame().split("\n");
  const last = rows.findLastIndex((row) => /\b(?:on|off)\s*│/u.test(row));
  expect(last).toBeGreaterThan(0);
  expect(rows[last + 1]?.trim()).toBe("│");
  expect(rows[last + 2]).toContain("───");
});

it("keeps every panel heading within a row of what it heads, down to the sidebar's foot", async () => {
  const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 40 });
  mounted = t;
  await t.settle();
  const rows = t.view.frame().split("\n");
  const column = rows.find((row) => row.includes("Panels"))?.indexOf("│") ?? -1;
  const side = rows.map((row) => row.slice(0, column));
  const at = (needle: string): number => side.findIndex((row) => row.includes(needle));
  expect(at("Checkpoints") - at("LEFTBAR")).toBe(2);
  expect(at("LEFTBAR") - at("Sidebar panels")).toBe(1);
  expect(at("None yet") - at("Checkpoints")).toBe(1);
  expect(at("Desktop") - at("Notifications")).toBe(1);
  // One sidebar down to the foot: the line stands beside the panels and the folder alike.
  expect(rows.slice(at("Panels"), at("/work") + 1).filter((row) => !lined(row, column))).toEqual(
    [],
  );
});
