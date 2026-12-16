import { useState, type ReactElement } from "react";
import { render } from "sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { ScrollBox } from "../../../../apps/sypi/src/features/plugin-views/scroll-box.tsx";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { useStore } from "../../../../apps/sypi/src/state/store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { useEnvironment } from "../../../../apps/sypi/src/theme/context.tsx";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

const catalog = buildCatalog(builtinThemes());

/** What a feature would draw: a labelled line. */
const label = (text: string) => (): ReactElement => <span>{text}</span>;

/** Remembers how many times it was mounted: a remount shows a new number. */
let mounts = 0;
function Counter(): ReactElement {
  const [serial] = useState(() => ++mounts);
  return <span>{`composer-mount-${serial}`}</span>;
}

function ThemedComposer(): ReactElement {
  const { theme, config } = useEnvironment();
  const { pad, padCard } = theme.spacing[config.density];
  return (
    <div className={pad}>
      <div className={`flex flex-row border border-border ${padCard}`}>
        <span>{`${theme.icons.prompt} prompt-line`}</span>
      </div>
    </div>
  );
}

// The plugin panel scrolls its own body, as the real slot does; the shell only bounds it. Like the host, it reads the keyboard and home state from the app.
const tall = (app: ReturnType<typeof createAppStore>) =>
  function Tall(): ReactElement {
    const focused = useStore(app, (state) => state.panelFocused === true);
    const home = useStore(app, (state) => state.panelHome === true);
    return (
      <ScrollBox focused={focused} home={home} onFocusChange={() => undefined}>
        <div className="flex flex-col shrink-0">
          {Array.from({ length: 40 }, (_, at) => (
            <span key={at}>{`panel-row-${at}`}</span>
          ))}
        </div>
      </ScrollBox>
    );
  };

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns: number; rows: number } = { columns: 120, rows: 36 },
  open = true,
) {
  // These tests find the header by its title, which is off by default.
  const config = testConfig({ ...settings, header: { showTitle: true, ...settings["header"] } });
  const configStore = createStore<SypiConfig>(config);
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace: "/work" },
    // The right panel stays closed until asked for.
    ...(open ? { sidebars: { right: true } } : {}),
  });
  const actions = shippedActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  slots.declare("transcript", label("TRANSCRIPT"));
  slots.declare("todos", label("TODOS"));
  slots.declare("intent", label("INTENT"));
  slots.declare("composer", () => <Counter />);
  slots.declare("statusline", label("STATUS"));
  slots.declare("sidebar.left", label("LEFTBAR"));
  slots.declare("sidebar.right", label("RIGHTBAR"));
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const app = (
    <App store={store} catalog={catalog} config={configStore} actions={actions} slots={slots} />
  );
  const view = await render(app, { ...size, tailwind: { theme: tailwindThemeCss(first) } });
  /** Lets pending store and registry updates reach the frame. */
  const settle = () => view.rerender(app);
  const setLayout = (layout: Partial<SypiConfig["layout"]>) =>
    configStore.set((current) => ({ ...current, layout: { ...current.layout, ...layout } }));
  return { view, actions, slots, setLayout, settle, app: store };
}

/** The line index of the first line containing `text`, or -1. */
const lineOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

/** The column where `needle` starts on the first line containing `line`, or -1. */
const columnOf = (frame: string, line: string, needle = line): number =>
  frame
    .split("\n")
    .find((text) => text.includes(line))
    ?.indexOf(needle) ?? -1;

describe("Shell compositions", () => {
  it("Full draws header, sidebars and the centre regions in order", async () => {
    const { view } = await mount({ layout: { todosInSidebar: false } }, { columns: 160, rows: 36 });
    try {
      const frame = view.frame();
      const order = ["SyPi", "TRANSCRIPT", "TODOS", "INTENT", "composer-mount", "STATUS"].map(
        (text) => lineOf(frame, text),
      );
      expect(order.every((line) => line >= 0)).toBe(true);
      expect(order).toEqual(order.toSorted((a, b) => a - b));
      expect(frame).toContain("LEFTBAR");
      expect(frame).toContain("RIGHTBAR");
    } finally {
      await view.unmount();
    }
  });

  it("lets the plugin panel grow to the configured rows before it scrolls", async () => {
    const shown = async (maxRows: number) => {
      const { view, slots, app, settle } = await mount(
        { pluginViews: { maxRows } },
        { columns: 120, rows: 60 },
      );
      slots.declare("plugin.views", tall(app));
      await settle();
      const count = (view.frame().match(/panel-row-\d+/gu) ?? []).length;
      await view.unmount();
      return count;
    };
    const small = await shown(6);
    const large = await shown(20);
    expect(small).toBeLessThanOrEqual(6);
    expect(large).toBeGreaterThan(small + 8);
  });

  it("holds the plugin panel to its share of a short window", async () => {
    const shown = async (maxShare: number) => {
      const { view, slots, app, settle } = await mount(
        { pluginViews: { maxRows: 30, maxShare } },
        { columns: 120, rows: 36 },
      );
      slots.declare("plugin.views", tall(app));
      await settle();
      const count = (view.frame().match(/panel-row-\d+/gu) ?? []).length;
      await view.unmount();
      return count;
    };
    const share = await shown(30);
    expect(share).toBeLessThanOrEqual(11);
    expect(await shown(80)).toBeGreaterThan(share + 8);
  });

  it("lets the plugin panel grow to its focused share while the keyboard is in it", async () => {
    const { view, slots, app, settle } = await mount(
      { pluginViews: { maxRows: 30, maxShare: 30, focusShare: 80 } },
      { columns: 120, rows: 36 },
    );
    slots.declare("plugin.views", tall(app));
    await settle();
    const count = () => (view.frame().match(/panel-row-\d+/gu) ?? []).length;
    const resting = count();
    app.set((state) => ({ ...state, panelFocused: true }));
    await settle();
    expect(count()).toBeGreaterThan(resting + 8);
    await view.unmount();
  });

  it("lets the plugin panel use the home share on the empty home screen, by its own setting", async () => {
    const shown = async (homeShare: number) => {
      const { view, slots, app, settle } = await mount(
        { pluginViews: { maxRows: 100, maxShare: 30, homeShare } },
        { columns: 120, rows: 40 },
      );
      slots.declare("plugin.views", tall(app));
      app.set((state) => ({ ...state, panelHome: true }));
      await settle();
      const count = (view.frame().match(/panel-row-\d+/gu) ?? []).length;
      // The transcript keeps its minimum rows whatever the panel takes.
      const frame = view.frame();
      await view.unmount();
      return { count, frame };
    };
    const small = await shown(20);
    const large = await shown(90);
    expect(small.count).toBeLessThanOrEqual(12);
    expect(large.count).toBeGreaterThan(small.count + 12);
    expect(large.frame).toContain("TRANSCRIPT");
  });

  it("with nothing installed the regions draw nothing but the header", async () => {
    const config = testConfig({ header: { showTitle: true } });
    const store = createAppStore({ themeId: config.theme.id, runtime: undefined });
    const first = catalog.get(config.theme.id);
    if (first === undefined) throw new Error("theme missing");
    const view = await render(
      <App
        store={store}
        catalog={catalog}
        config={createStore(config)}
        actions={shippedActionRegistry()}
      />,
      { columns: 120, rows: 36, tailwind: { theme: tailwindThemeCss(first) } },
    );
    try {
      expect(view.frame()).toContain("SyPi");
      expect(view.frame()).not.toContain("LEFTBAR");
    } finally {
      await view.unmount();
    }
  });

  it("Minimal draws the conversation regions without header or sidebars", async () => {
    const { view } = await mount({ ui: { mode: "minimal" } }, { columns: 160, rows: 36 });
    try {
      const frame = view.frame();
      expect(frame).not.toContain("SyPi");
      expect(frame).not.toContain("LEFTBAR");
      expect(frame).not.toContain("RIGHTBAR");
      const order = ["TRANSCRIPT", "TODOS", "INTENT", "composer-mount", "STATUS"].map((text) =>
        lineOf(frame, text),
      );
      expect(order.every((line) => line >= 0)).toBe(true);
      expect(order).toEqual(order.toSorted((a, b) => a - b));
      // One cell in from the left edge, as the conversation is everywhere in Minimal.
      expect(columnOf(frame, "TRANSCRIPT")).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("each presentation draws the default declared for it", async () => {
    const full = await mount();
    const minimal = await mount({ ui: { mode: "minimal" } });
    try {
      for (const { slots } of [full, minimal]) {
        slots.declare("statusline", label("FULL-BAR"), "full");
        slots.declare("statusline", label("MINIMAL-BAR"), "minimal");
      }
      await full.settle();
      await minimal.settle();
      expect(full.view.frame()).toContain("FULL-BAR");
      expect(full.view.frame()).not.toContain("MINIMAL-BAR");
      expect(minimal.view.frame()).toContain("MINIMAL-BAR");
      expect(minimal.view.frame()).not.toContain("FULL-BAR");
    } finally {
      await full.view.unmount();
      await minimal.view.unmount();
    }
  });

  it("sidebars show at 120 columns when the threshold allows and hide at 40", async () => {
    const wide = await mount({ layout: { rightSidebarMinColumns: 100 } });
    const phone = await mount({}, { columns: 40, rows: 20 }, false);
    try {
      expect(wide.view.frame()).toContain("LEFTBAR");
      expect(wide.view.frame()).toContain("RIGHTBAR");
      expect(phone.view.frame()).not.toContain("LEFTBAR");
      expect(phone.view.frame()).not.toContain("RIGHTBAR");
      expect(phone.view.frame()).toContain("composer-mount");
      expect(phone.view.frame()).toContain("SyPi");
    } finally {
      await wide.view.unmount();
      await phone.view.unmount();
    }
  });

  it("the right sidebar stays closed until asked for, even where it fits", async () => {
    const { view } = await mount({ layout: { rightSidebarMinColumns: 100 } }, undefined, false);
    try {
      expect(view.frame()).toContain("LEFTBAR");
      expect(view.frame()).not.toContain("RIGHTBAR");
    } finally {
      await view.unmount();
    }
  });

  it("the sidebar width setting moves the centre column", async () => {
    const narrow = await mount({ layout: { leftSidebarWidth: 20 } });
    const broad = await mount({ layout: { leftSidebarWidth: 40 } });
    try {
      expect(columnOf(broad.view.frame(), "TRANSCRIPT")).toBeGreaterThan(
        columnOf(narrow.view.frame(), "TRANSCRIPT"),
      );
    } finally {
      await narrow.view.unmount();
      await broad.view.unmount();
    }
  });

  it("short terminals drop the todo stack and intent line", async () => {
    const { view } = await mount({}, { columns: 120, rows: 16 });
    try {
      expect(view.frame()).not.toContain("TODOS");
      expect(view.frame()).not.toContain("INTENT");
      expect(view.frame()).toContain("composer-mount");
    } finally {
      await view.unmount();
    }
  });

  it("restore-default-layout removes a replacement and is always an action", async () => {
    const { view, actions, slots, settle } = await mount();
    try {
      slots.register({
        slot: "statusline",
        owner: "pack",
        op: { kind: "replace" },
        render: label("CUSTOMSTATUS"),
      });
      await view.findByText(/CUSTOMSTATUS/u);
      await actions.run("layout.restore");
      await settle();
      expect(view.frame()).not.toContain("CUSTOMSTATUS");
      expect(view.frame()).toContain("STATUS");
    } finally {
      await view.unmount();
    }
  });
});

describe("Header and settings", () => {
  it("the title label and gem glyph come from settings", async () => {
    const { view } = await mount({ labels: { title: "Atelier" }, gem: { glyph: "@" } });
    try {
      expect(view.frame()).toContain("Atelier");
      expect(view.frame()).toContain("@");
    } finally {
      await view.unmount();
    }
  });

  it("the theme action switches the live theme", async () => {
    const { view, actions, slots } = await mount();
    try {
      slots.declare("statusline", () => <Theme />);
      await view.findByText(/Synthryn Dark/u);
      await actions.run("theme.set", "paper");
      await view.findByText(/Synthryn Paper/u);
      expect(view.frame()).not.toContain("Synthryn Dark");
    } finally {
      await view.unmount();
    }
  });

  it("density setting changes the spacing around the composer prompt", async () => {
    const comfortable = await mount();
    const compact = await mount({ layout: { density: "compact" } });
    comfortable.slots.declare("composer", () => <ThemedComposer />);
    compact.slots.declare("composer", () => <ThemedComposer />);
    try {
      await comfortable.view.findByText(/prompt-line/u);
      await compact.view.findByText(/prompt-line/u);
      expect(columnOf(compact.view.frame(), "prompt-line", "\u276f")).toBeGreaterThan(0);
      expect(columnOf(compact.view.frame(), "prompt-line", "\u276f")).toBeLessThan(
        columnOf(comfortable.view.frame(), "prompt-line", "\u276f"),
      );
    } finally {
      await comfortable.view.unmount();
      await compact.view.unmount();
    }
  });
});

function Theme(): ReactElement {
  return <span>{useEnvironment().theme.name}</span>;
}
