import { join } from "node:path";
import { type RenderContext, type RenderedRegion, setKeybindings } from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { ResolvedPaths } from "../src/core/package-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { InMemorySettingsStorage } from "../src/core/settings-storage.ts";
import { ConfigSelectorComponent } from "../src/modes/interactive/components/config-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const agentDir = "/tmp/pi-config-selector-agent";
const projectDir = "/tmp/pi-config-selector-project";

const DOWN = "\x1b[B";
const CTRL_C = "\x03";

function emptyPaths(): ResolvedPaths {
  return { extensions: [], skills: [], prompts: [], themes: [] };
}

function packageExtensionPaths(packageRoot: string, names: string[]): ResolvedPaths {
  return {
    ...emptyPaths(),
    extensions: names.map((name) => ({
      path: join(packageRoot, "extensions", name),
      enabled: true,
      metadata: { source: "npm:pi-tools", scope: "user", origin: "package", baseDir: packageRoot },
    })),
  };
}

function userThemePaths(names: string[]): ResolvedPaths {
  return {
    ...emptyPaths(),
    themes: names.map((name) => ({
      path: join(agentDir, "themes", name),
      enabled: true,
      metadata: {
        source: "auto",
        scope: "user",
        origin: "top-level",
        baseDir: join(agentDir, "themes"),
      },
    })),
  };
}

function createSelector(options: {
  resolvedPaths: ResolvedPaths;
  terminalHeight?: number;
  writeScope?: "global" | "project";
  onClose?: () => void;
}): { selector: ConfigSelectorComponent; settingsManager: SettingsManager } {
  const settingsManager = SettingsManager.fromStorage(new InMemorySettingsStorage(), {
    projectTrusted: true,
  });
  const selector = new ConfigSelectorComponent(
    { global: options.resolvedPaths, project: options.resolvedPaths },
    settingsManager,
    projectDir,
    agentDir,
    options.onClose ?? (() => {}),
    () => {},
    options.terminalHeight ?? 24,
    options.writeScope ?? "global",
  );
  return { selector, settingsManager };
}

describe("config selector", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    // Ensure test isolation: keybindings are a global singleton
    setKeybindings(new KeybindingsManager());
  });

  it("stays within the terminal height budget in scrolled and unscrolled states", () => {
    const names = Array.from({ length: 30 }, (_unused, index) => `ext-${index}.ts`);
    const { selector } = createSelector({
      resolvedPaths: packageExtensionPaths(join(projectDir, "pkg"), names),
      terminalHeight: 20,
    });

    expect(selector.render(80).length).toBeLessThanOrEqual(20);

    const list = selector.getResourceList();
    for (let step = 0; step < 15; step += 1) list.handleInput(DOWN);
    const scrolled = selector.render(80);
    expect(scrolled.length).toBeLessThanOrEqual(20);
    expect(stripAnsi(scrolled.join("\n"))).toContain("/30)");

    const few = createSelector({
      resolvedPaths: packageExtensionPaths(join(projectDir, "pkg"), ["only.ts"]),
      terminalHeight: 20,
    });
    expect(few.selector.render(80).length).toBeLessThanOrEqual(20);
  });

  it("supports hover, click, and clamped wheel navigation on resource rows", () => {
    const { selector, settingsManager } = createSelector({
      resolvedPaths: userThemePaths(["alpha.json", "beta.json"]),
    });
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(100, context);
    const list = selector.getResourceList();
    const alphaPath = join(agentDir, "themes", "alpha.json");
    const betaPath = join(agentDir, "themes", "beta.json");
    const alphaRegion = regions.find((region) => region.id === `resource:themes:${alphaPath}`);
    const betaRegion = regions.find((region) => region.id === `resource:themes:${betaPath}`);
    expect(selector.pointerPolicy).toBe("full");
    expect(list.pointerPolicy).toBe("full");
    expect(alphaRegion).toBeDefined();
    expect(betaRegion).toBeDefined();
    expect(alphaRegion?.activateOnRelease).toBe(true);
    expect(betaRegion?.activateOnRelease).toBe(true);

    alphaRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(stripAnsi(selector.render(80).join("\n"))).toContain(">     [x] alpha.json");
    alphaRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(stripAnsi(selector.render(80).join("\n"))).toContain(">     [x] beta.json");
    betaRegion?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(settingsManager.getGlobalSettings().themes).toEqual(["-beta.json"]);
  });

  it("switches scope from the clickable header title", () => {
    const { selector } = createSelector({
      resolvedPaths: userThemePaths(["alpha.json"]),
    });
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(100, context);

    regions
      .find((region) => region.id === "config-scope-toggle")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });

    expect(stripAnsi(selector.render(100).join("\n"))).toContain("project local resources");
  });

  it("refreshes the sibling scope and inherit cycle after a global toggle", () => {
    const { selector, settingsManager } = createSelector({
      resolvedPaths: userThemePaths(["ember.json"]),
    });
    const list = selector.getResourceList();

    // Disable in global mode, then look at the same resource in project mode
    list.handleInput(" ");
    expect(settingsManager.getGlobalSettings().themes).toEqual(["-ember.json"]);

    list.handleInput("\t");
    expect(stripAnsi(selector.render(80).join("\n"))).toContain("[ ] ember.json");

    // Cycling from inherit must now re-enable (project load), not write a
    // redundant unload of an already-disabled inherited resource
    list.handleInput(" ");
    const themePath = join(agentDir, "themes", "ember.json");
    expect(settingsManager.getProjectSettings().themes).toEqual([themePath, `+${themePath}`]);
  });

  it("keeps the selection when an unbound key leaves the query unchanged", () => {
    const { selector } = createSelector({
      resolvedPaths: packageExtensionPaths(join(projectDir, "pkg"), ["alpha.ts", "beta.ts"]),
    });
    const list = selector.getResourceList();

    list.handleInput(DOWN);
    const selectedLine = (): string | undefined =>
      selector
        .render(80)
        .map((line) => stripAnsi(line))
        .find((line) => line.startsWith("> ") && line.includes("["));
    expect(selectedLine()).toContain("beta.ts");

    list.handleInput("\x07");
    expect(selectedLine()).toContain("beta.ts");
  });

  it("closes via the cancel binding on ctrl+c", () => {
    let closed = 0;
    const { selector } = createSelector({
      resolvedPaths: packageExtensionPaths(join(projectDir, "pkg"), ["alpha.ts"]),
      onClose: () => {
        closed += 1;
      },
    });

    selector.getResourceList().handleInput(CTRL_C);
    expect(closed).toBe(1);
  });

  it("toggles on enter as well as space", () => {
    const { selector, settingsManager } = createSelector({
      resolvedPaths: userThemePaths(["ember.json"]),
    });
    selector.getResourceList().handleInput("\r");
    expect(settingsManager.getGlobalSettings().themes).toEqual(["-ember.json"]);
  });

  it("advertises the keys the handler already binds (legend-vs-handler agreement)", () => {
    const { selector } = createSelector({
      resolvedPaths: packageExtensionPaths(join(projectDir, "pkg"), ["alpha.ts", "beta.ts"]),
    });
    // Rendered wide enough that the header hint isn't clipped by width.
    const header = stripAnsi(selector.render(120).join("\n"));
    // Arrows/pgup/pgdn navigate and enter toggles alongside space, but the
    // header hint used to mention only space, tab, and esc.
    expect(header).toContain("move");
    expect(header).toContain("pgup/pgdn");
    expect(header).toContain("toggle");
    expect(header).toMatch(/enter/);

    const list = selector.getResourceList();
    const selectedLine = (): string | undefined =>
      selector
        .render(80)
        .map((line) => stripAnsi(line))
        .find((line) => line.startsWith("> ") && line.includes("["));
    expect(selectedLine()).toContain("alpha.ts");
    list.handleInput(DOWN);
    expect(selectedLine()).toContain("beta.ts");
    list.handleInput("\x1b[A"); // up
    expect(selectedLine()).toContain("alpha.ts");
  });

  it("tells the user how to clear a query that filtered every resource out", () => {
    const { selector } = createSelector({
      resolvedPaths: packageExtensionPaths(join(projectDir, "pkg"), ["alpha.ts", "beta.ts"]),
    });
    const list = selector.getResourceList();
    for (const character of "zzz") list.handleInput(character);
    const body = stripAnsi(selector.render(80).join("\n"));
    expect(body).toContain('no resources matching "zzz" — backspace to clear');
  });

  it("filters grouped resources through the shared picker and toggles the visible match", () => {
    const { selector, settingsManager } = createSelector({
      resolvedPaths: userThemePaths(["alpha.json", "beta.json"]),
    });
    const list = selector.getResourceList();

    for (const character of "beta") list.handleInput(character);
    const body = stripAnsi(selector.render(80).join("\n"));
    expect(body).toContain("themes");
    expect(body).toContain(">     [x] beta.json");
    expect(body).not.toContain("alpha.json");

    list.handleInput("\r");
    expect(settingsManager.getGlobalSettings().themes).toEqual(["-beta.json"]);
  });
});
