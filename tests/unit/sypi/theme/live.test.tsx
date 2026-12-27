import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReactElement } from "react";
import { render } from "@synthryn/sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { useEnvironment } from "../../../../apps/sypi/src/theme/context.tsx";
import {
  publishThemesDirectory,
  watchThemes,
  type ThemeWatch,
} from "../../../../apps/sypi/src/theme/live.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { terminalTheme } from "../../../../apps/sypi/src/theme/terminal.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { userThemesDirectory } from "../../../../packages/runtime/src/plugins/user-themes.ts";

const folders: string[] = [];
const watches: ThemeWatch[] = [];
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), "sypi-live-themes-"));
  folders.push(made);
  return made;
};
const watch = (directory: string): ThemeWatch => {
  const made = watchThemes({
    builtin: builtinThemes(),
    directory: () => directory,
    initial: buildCatalog(builtinThemes()),
    pollMs: 20,
  });
  watches.push(made);
  return made;
};
const aurora = (name = "Aurora") =>
  JSON.stringify({ id: "aurora", name, extends: builtinThemes()[0]?.id });
/** Resolves on the catalog reload after which `done` holds. */
const until = (live: ThemeWatch, done: () => boolean): Promise<void> =>
  new Promise((resolve) => {
    if (done()) return resolve();
    const unsubscribe = live.catalog.subscribe(() => {
      if (!done()) return;
      unsubscribe();
      resolve();
    });
  });

afterEach(() => {
  for (const made of watches.splice(0)) made.stop();
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

describe("the live theme catalog", () => {
  it("lists a theme written to the folder, follows its edits and drops it when deleted", async () => {
    const directory = folder();
    const live = watch(directory);
    let notified = 0;
    live.catalog.subscribe(() => notified++);
    expect(live.catalog.get("aurora")).toBeUndefined();

    writeFileSync(join(directory, "aurora.json"), aurora());
    await until(live, () => live.catalog.get("aurora") !== undefined);
    expect(live.catalog.get("aurora")?.name).toBe("Aurora");
    expect(live.catalog.themes.map((theme) => theme.id)).toContain("aurora");

    writeFileSync(join(directory, "aurora.json"), aurora("Aurora Borealis"));
    await until(live, () => live.catalog.get("aurora")?.name === "Aurora Borealis");

    writeFileSync(join(directory, "broken.json"), "{ not json");
    await until(live, () =>
      live.catalog.problems.some((problem) => problem.includes("broken.json")),
    );
    expect(live.catalog.get("aurora")).toBeDefined();

    rmSync(join(directory, "aurora.json"));
    await until(live, () => live.catalog.get("aurora") === undefined);
    expect(notified).toBeGreaterThanOrEqual(4);
  });

  it("swaps a built-in theme, keeps the user's themes and carries the swap into their children", async () => {
    const directory = folder();
    writeFileSync(
      join(directory, "mine.json"),
      JSON.stringify({ id: "mine", name: "Mine", extends: "terminal" }),
    );
    const live = watch(directory);
    live.catalog.replaceBuiltin?.(
      terminalTheme({ foreground: null, background: "#fdf6e3", palette: null }),
    );
    await until(live, () => live.catalog.get("terminal")?.scheme === "light");
    expect(live.catalog.get("mine")?.colors.canvas).toBe("#fdf6e3");
    expect(live.catalog.get("synthryn")?.scheme).toBe("dark");
  });

  it("publishes the folder for the runtime to hand to the theme pack", () => {
    const state = folder();
    expect(userThemesDirectory(state)).toBeUndefined();
    publishThemesDirectory(state, "/home/me/.sypi/themes");
    expect(userThemesDirectory(state)).toBe("/home/me/.sypi/themes");
    publishThemesDirectory(state, "/elsewhere");
    expect(userThemesDirectory(state)).toBe("/elsewhere");
    writeFileSync(join(state, "user-themes.json"), JSON.stringify({ directory: "relative" }));
    expect(userThemesDirectory(state)).toBeUndefined();
  });
});

function NameProbe(): ReactElement {
  return <span>{`theme-now:${useEnvironment().theme.name}`}</span>;
}

describe("applying a theme installed while the app runs", () => {
  it("shows the chosen theme as soon as its file appears, with no restart", async () => {
    const directory = folder();
    const live = watch(directory);
    const config = testConfig();
    const store = createAppStore({ themeId: "aurora", runtime: undefined });
    const actions = createActionRegistry();
    registerDefaultActions(actions, { store, catalog: live.catalog, exit: () => undefined });
    expect(await actions.run("theme.set", "aurora")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("unknown theme"),
    });
    const slots = createSlotRegistry();
    slots.declare("transcript", () => <NameProbe />);
    const first = buildCatalog(builtinThemes()).themes[0];
    if (first === undefined) throw new Error("no built-in theme");
    const app = (
      <App
        store={store}
        catalog={live.catalog}
        config={createStore(config)}
        actions={actions}
        slots={slots}
      />
    );
    const view = await render(app, {
      columns: 100,
      rows: 30,
      tailwind: { theme: tailwindThemeCss(first) },
    });
    try {
      expect(view.frame()).toContain(`theme-now:${first.name}`);

      writeFileSync(join(directory, "aurora.json"), aurora());
      await until(live, () => live.catalog.get("aurora") !== undefined);
      await view.rerender(app);
      expect(view.frame()).toContain("theme-now:Aurora");
      expect(await actions.run("theme.set", "aurora")).toMatchObject({ ok: true });
    } finally {
      await view.unmount();
    }
  });
});
