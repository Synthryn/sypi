import { render } from "@synthryn/sytui/testing";
import { describe, expect, it, vi } from "vitest";
import { mount } from "../features/composer/harness.tsx";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { Header } from "../../../../apps/sypi/src/shell/header.tsx";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import type * as ControlSizes from "../../../../apps/sypi/src/ui/control-size.ts";
import { RightRail } from "../../../../apps/sypi/src/shell/right-rail.tsx";
import { SlotsProvider } from "../../../../apps/sypi/src/slots/slot.tsx";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { mountKit } from "../ui/testing.tsx";

// The frame holds no heights: the two-row class is swapped for a border the test can see.
vi.mock("../../../../apps/sypi/src/ui/control-size.ts", async (original) => ({
  ...(await original<typeof ControlSizes>()),
  DOUBLE_HEIGHT: "border",
}));

const catalog = buildCatalog(builtinThemes());

/** Whether the control named `label` got the tall height: a border line sits right above it. */
function tall(frame: string, label: string): boolean {
  const rows = frame.split("\n");
  const at = rows.findIndex((row) => row.includes(label));
  const column = rows[at]?.indexOf(label) ?? -1;
  return /[\u2500-\u257f]/u.test(rows[at - 1]?.[column] ?? "");
}

async function header(columns: number, rows: number, graphics: boolean): Promise<string> {
  const config = testConfig({});
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const actions = shippedActionRegistry();
  const app = createAppStore({ themeId: theme.id, runtime: undefined });
  registerDefaultActions(actions, { store: app, catalog, exit: () => undefined });
  const view = await render(
    <SlotsProvider value={createSlotRegistry()}>
      <EnvironmentProvider value={{ theme, config, actions, graphics }}>
        <div className="flex flex-col">
          <Header app={app} />
        </div>
      </EnvironmentProvider>
    </SlotsProvider>,
    {
      columns,
      rows,
      renderer: graphics ? "kitty" : "cell",
      tailwind: { theme: tailwindThemeCss(theme) },
    },
  );
  const frame = view.frame();
  await view.unmount();
  return frame;
}

async function composer(columns: number, rows: number, graphics: boolean): Promise<string> {
  const t = await mount({}, { columns, rows, graphics });
  const frame = t.view.frame();
  await t.view.unmount();
  return frame;
}

describe("header and composer controls", () => {
  it.each([
    [100, 30],
    [120, 36],
  ])("take one height in a %ix%i window", async (columns, rows) => {
    for (const graphics of [false, true]) {
      const top = await header(columns, rows, graphics);
      const bottom = await composer(columns, rows, graphics);
      expect([tall(top, "Settings"), tall(top, "Commands"), tall(bottom, "Send")]).toEqual([
        graphics,
        graphics,
        graphics,
      ]);
    }
  });
});

describe("the side panel", () => {
  it.each([
    [100, 30],
    [120, 36],
  ])("shows its selected tab whole in a %ix%i window", async (columns, rows) => {
    const slots = createSlotRegistry();
    slots.declare("sidebar.right", () => null);
    const app = createAppStore({ themeId: "sypi", runtime: undefined });
    for (const owner of ["outline", "subagents", "goal"]) {
      slots.register({ slot: "sidebar.right", owner, op: { kind: "add" }, render: () => null });
    }
    const t = await mountKit(
      <SlotsProvider value={slots}>
        <div className="flex flex-row">
          <div className="flex flex-col w-[32ch]">
            <RightRail app={app} initialTab="outline" />
          </div>
        </div>
      </SlotsProvider>,
      {},
      { columns, rows },
    );
    try {
      for (const label of ["Todos", "Changes", "Jobs", "Outline", "Subagents", "Goal"]) {
        expect(t.view.frame()).toContain(label);
      }
    } finally {
      await t.view.unmount();
    }
  });
});
