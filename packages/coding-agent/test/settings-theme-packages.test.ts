import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PackageSource } from "../src/core/settings-manager.ts";
import { ThemePackagesSubmenu } from "../src/modes/interactive/components/settings-theme-package-rows.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

type NoticeLevel = "info" | "warning" | "error";

function typeText(component: ThemePackagesSubmenu, value: string): void {
  for (const character of value) component.handleInput(character);
}

describe("Settings theme packages", () => {
  beforeEach(() => initTheme("dark"));

  it("shows configured sources and an install action", () => {
    const sources: PackageSource[] = ["npm:example-themes"];
    const submenu = new ThemePackagesSubmenu(
      {
        packages: () => sources,
        install: vi.fn<() => Promise<void>>(async () => {}),
        onNotice: vi.fn<(message: string, level: NoticeLevel) => void>(),
      },
      vi.fn<() => void>(),
    );

    const rendered = submenu.render(80).join("\n");
    expect(rendered).toContain("install package");
    expect(rendered).toContain("npm:example-themes");
  });

  it("confirms a source before installing it", async () => {
    const sources: PackageSource[] = [];
    const install = vi.fn<(source: string) => Promise<void>>(async (source: string) => {
      sources.push(source);
    });
    const done = vi.fn<() => void>();
    const submenu = new ThemePackagesSubmenu(
      {
        packages: () => sources,
        install,
        onNotice: vi.fn<(message: string, level: NoticeLevel) => void>(),
      },
      done,
    );

    submenu.handleInput("\r");
    typeText(submenu, "npm:example-themes");
    submenu.handleInput("\r");
    expect(submenu.render(80).join("\n")).toContain("confirm theme package install");
    expect(install).not.toHaveBeenCalled();

    submenu.handleInput("\u001b[B");
    submenu.handleInput("\r");
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(install).toHaveBeenCalledWith("npm:example-themes");
    expect(done).toHaveBeenCalledWith("1 package");
  });
});
