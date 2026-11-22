import { render } from "sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../actions/defaults.ts";
import { createActionRegistry } from "../actions/registry.ts";
import { App } from "../app.tsx";
import { createStore } from "../state/store.ts";
import { testConfig } from "../testing/settings.ts";
import { createAppStore } from "../state/app-state.ts";
import { tailwindThemeCss } from "../theme/css.ts";
import { buildCatalog } from "../theme/registry.ts";
import { BUILTIN_THEMES } from "../theme/themes/builtin.ts";

/** The column of the composer prompt glyph in a frame. */
const promptColumn = (frame: string): number =>
  frame
    .split("\n")
    .find((line) => line.includes("Message SyPi"))
    ?.indexOf("\u276f") ?? -1;

const catalog = buildCatalog(BUILTIN_THEMES);

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const config = testConfig(settings);
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace: "/work" },
  });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const view = await render(
    <App store={store} catalog={catalog} config={createStore(config)} actions={actions} />,
    {
      columns: 80,
      rows: 24,
      tailwind: { theme: tailwindThemeCss(first) },
    },
  );
  return { view, actions };
}

describe("Full shell", () => {
  it("shows the header, empty transcript, composer placeholder and status line", async () => {
    const { view } = await mount();
    try {
      const frame = view.frame();
      expect(frame).toContain("SyPi");
      expect(frame).toContain("Nothing here yet");
      expect(frame).toContain("Message SyPi");
      expect(frame).toContain("runtime");
      expect(frame).toContain("Synthryn Dark");
    } finally {
      await view.unmount();
    }
  });

  it("every visible label and the gem glyph come from settings", async () => {
    const { view } = await mount({
      labels: {
        title: "Atelier",
        emptyTranscript: "Quiet.",
        composerPlaceholder: "Say something",
      },
      gem: { glyph: "@" },
    });
    try {
      const frame = view.frame();
      expect(frame).toContain("Atelier");
      expect(frame).toContain("Quiet.");
      expect(frame).toContain("Say something");
      expect(frame).not.toContain("Message SyPi");
      expect(frame).toContain("@");
    } finally {
      await view.unmount();
    }
  });

  it("the theme action switches the live theme and the shell shows it", async () => {
    const { view, actions } = await mount();
    try {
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
    try {
      expect(promptColumn(compact.view.frame())).toBeGreaterThan(0);
      expect(promptColumn(compact.view.frame())).toBeLessThan(
        promptColumn(comfortable.view.frame()),
      );
    } finally {
      await comfortable.view.unmount();
      await compact.view.unmount();
    }
  });
});
