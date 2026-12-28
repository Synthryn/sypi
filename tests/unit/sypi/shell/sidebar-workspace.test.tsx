import { afterEach, expect, it } from "vitest";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { mountShell } from "./testing.tsx";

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

it("never breaks the sidebar's right line at a section rule on cells", async () => {
  const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 30 });
  mounted = t;
  await t.settle();
  const rows = t.view.frame().split("\n");
  const edge = rows.findIndex((row) => row.includes("Panels"));
  const column = rows[edge]?.indexOf("│") ?? -1;
  expect(column).toBeGreaterThan(0);
  // The rule above the panels ends beside the line, not across it.
  expect(rows[edge - 2]?.[column]).toBe("│");
});
