import { join } from "node:path";
import { setKeybindings } from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { ResolvedPaths } from "../src/core/package-manager.ts";
import { InMemorySettingsStorage, SettingsManager } from "../src/core/settings-manager.ts";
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
});
