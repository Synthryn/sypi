import { showFocus } from "../../../../helpers/sytui-version.ts";
import { Fragment, type ReactNode } from "react";
import { render } from "@synthryn/sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../../apps/sypi/src/app.tsx";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { ViewButton } from "../../../../../apps/sypi/src/features/plugin-views/controls.tsx";
import { ScrollBox } from "../../../../../apps/sypi/src/features/plugin-views/scroll-box.tsx";

const catalog = buildCatalog(builtinThemes());

/** A long panel inside the real shell whose last row holds two buttons. */
async function mountLong(
  rows: number,
  settings: Record<string, Record<string, unknown>> = {},
  withMiddle = false,
) {
  const config = testConfig(settings);
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace: "/work" },
  });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  /** The panel as the plugin-views host wires it: the keyboard being inside is kept in the app state the shell reads. */
  const Box = ({ children }: { readonly children: ReactNode }) => (
    <ScrollBox
      focused={useStore(store, (state) => state.panelFocused === true)}
      onFocusChange={(next) => store.set((state) => ({ ...state, panelFocused: next }))}
    >
      {children}
    </ScrollBox>
  );
  const slots = createSlotRegistry();
  const pressed: string[] = [];
  slots.declare("transcript", () => <span>TRANSCRIPT</span>);
  slots.declare("composer", () => <textarea />);
  slots.declare("plugin.views", () => (
    <Box>
      <ViewButton
        label="First action"
        tone="primary"
        disabled={false}
        onClick={() => pressed.push("first")}
      />
      {Array.from({ length: 60 }, (_, at) => (
        <Fragment key={at}>
          <span>{`panel-row-${at}`}</span>
          {withMiddle && at === 3 && (
            <ViewButton
              label="Middle action"
              tone="secondary"
              disabled={false}
              onClick={() => pressed.push("middle")}
            />
          )}
        </Fragment>
      ))}
      <ViewButton
        label="Last action"
        tone="secondary"
        disabled={false}
        onClick={() => pressed.push("last")}
      />
    </Box>
  ));
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const app = (
    <App
      store={store}
      catalog={catalog}
      config={createStore(config)}
      actions={actions}
      slots={slots}
    />
  );
  const view = await render(app, {
    columns: 100,
    rows,
    tailwind: { theme: tailwindThemeCss(first) },
  });
  await view.rerender(app);
  return { view, pressed, settle: () => view.rerender(app) };
}

const visible = (frame: string, text: string): boolean => frame.includes(text);

describe("a long plugin panel", () => {
  it("shows part of the panel by default and the first Tab enters at the top", async () => {
    const m = await mountLong(40);
    const rowsShown = (m.view.frame().match(/panel-row-\d+/gu) ?? []).length;
    // The default share is half the window: 20 of these 40 rows.
    expect(rowsShown).toBeGreaterThan(12);
    expect(visible(m.view.frame(), "Last action")).toBe(false);
    await m.view.user.press(m.view.getByRole("textbox"));
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}");
    await m.settle();
    // The first control is the one reached first, and the panel stays at its top.
    expect(visible(m.view.frame(), "panel-row-0")).toBe(true);
    expect(visible(m.view.frame(), "Last action")).toBe(false);
    await m.view.user.keyboard("{Enter}");
    expect(m.pressed).toEqual(["first"]);
    await m.view.unmount();
  });

  it("Tab walks down to the bottom button and brings it into view; Shift+Tab walks back up", async () => {
    const m = await mountLong(40);
    await m.view.user.press(m.view.getByRole("textbox"));
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}{Tab}");
    await m.settle();
    expect(visible(m.view.frame(), "Last action")).toBe(true);
    expect(visible(m.view.frame(), "panel-row-0")).toBe(false);
    await m.view.user.keyboard("{Enter}");
    await m.view.user.keyboard("{Shift>}{Tab}{/Shift}");
    await m.settle();
    expect(visible(m.view.frame(), "panel-row-0")).toBe(true);
    await m.view.user.keyboard("{Enter}");
    expect(m.pressed).toEqual(["last", "first"]);
    await m.view.unmount();
  });

  it("starts at its first row in a short window", async () => {
    const m = await mountLong(22);
    expect(visible(m.view.frame(), "panel-row-0")).toBe(true);
    await m.view.unmount();
  });

  it("walking back up to a control near the top shows the rows above it", async () => {
    const m = await mountLong(40, {}, true);
    await m.view.user.press(m.view.getByRole("textbox"));
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}{Tab}{Tab}");
    await m.settle();
    expect(visible(m.view.frame(), "Last action")).toBe(true);
    await m.view.user.keyboard("{Shift>}{Tab}{/Shift}");
    await m.settle();
    // The middle control sits on the first screen: the panel is back at its top, first row and all.
    expect(visible(m.view.frame(), "First action")).toBe(true);
    expect(visible(m.view.frame(), "panel-row-0")).toBe(true);
    await m.view.unmount();
  });

  it("the row cap is a setting: a lower cap shows fewer rows", async () => {
    const small = await mountLong(40, { pluginViews: { maxRows: 8 } });
    const count = (small.view.frame().match(/panel-row-\d+/gu) ?? []).length;
    await small.view.unmount();
    expect(count).toBeLessThanOrEqual(8);
    const large = await mountLong(40, { pluginViews: { maxRows: 100 } });
    const more = (large.view.frame().match(/panel-row-\d+/gu) ?? []).length;
    await large.view.unmount();
    expect(more).toBeGreaterThan(count + 10);
  });
});

describe("the more-below cue", () => {
  it.each([24, 30, 36, 40])("shows while the keyboard is in the panel (%i rows)", async (rows) => {
    const m = await mountLong(rows);
    await m.view.user.press(m.view.getByRole("textbox"));
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}");
    await m.settle();
    expect(visible(m.view.frame(), "More below")).toBe(true);
    await m.view.unmount();
  });

  it("shows while rows wait below the panel's frame and goes at the end", async () => {
    const m = await mountLong(40);
    expect(visible(m.view.frame(), "More below")).toBe(true);
    await m.view.user.press(m.view.getByRole("textbox"));
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}{Tab}");
    await m.settle();
    expect(visible(m.view.frame(), "Last action")).toBe(true);
    expect(visible(m.view.frame(), "More below")).toBe(false);
    await m.view.unmount();
  });
});
