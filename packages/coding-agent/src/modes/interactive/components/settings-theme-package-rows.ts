import {
  Container,
  type Component,
  SettingsList,
  Spacer,
  Text,
  type SettingItem,
} from "@synthryn/sypi-tui";
import type { PackageSource } from "../../../core/settings-manager.ts";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import { SelectSubmenu, TextSettingSubmenu } from "./settings-submenus.ts";
import type { SettingsConfig } from "./settings-config.ts";

type ThemePackagesConfig = NonNullable<SettingsConfig["themePackages"]>;

function packageSourceText(source: PackageSource): string {
  return typeof source === "string" ? source : source.source;
}

function packageCount(sources: readonly PackageSource[]): string {
  return `${sources.length} package${sources.length === 1 ? "" : "s"}`;
}

class ThemePackageInstallSubmenu extends Container {
  private readonly packages: ThemePackagesConfig;
  private readonly done: (selectedValue?: string) => void;
  private current: Component;

  constructor(packages: ThemePackagesConfig, done: (selectedValue?: string) => void) {
    super();
    this.packages = packages;
    this.done = done;
    this.current = new TextSettingSubmenu(
      "install theme package",
      'enter "npm:…", "git:…", a URL, or a local package path; remote packages may run install scripts',
      "",
      (value) => this.confirm(value.trim()),
      () => this.done(),
    );
    this.addChild(this.current);
  }

  handleInput(data: string): void {
    this.current.handleInput?.(data);
  }

  private replace(next: Component): void {
    this.removeChild(this.current);
    this.current = next;
    this.addChild(next);
  }

  private confirm(source: string): void {
    if (source === "") {
      this.packages.onNotice("themes: enter a package source", "warning");
      return;
    }

    this.replace(
      new SelectSubmenu(
        "confirm theme package install",
        `add ${source} to user package settings? remote sources may download and run third-party code`,
        [
          { value: "cancel", label: "cancel", description: "return without installing" },
          { value: "install", label: "install", description: "install and load its themes" },
        ],
        "cancel",
        (value) => {
          if (value === "install") {
            void this.install(source);
          } else {
            this.showInput(source);
          }
        },
        () => this.showInput(source),
      ),
    );
  }

  private async install(source: string): Promise<void> {
    this.replace(new Text(theme.fg("muted", `installing ${source}…`), 0, 0));
    try {
      await this.packages.install(source);
      this.packages.onNotice(`themes: installed ${source}`, "info");
      this.done(packageCount(this.packages.packages()));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.packages.onNotice(`themes: ${message}`, "error");
      this.showInput(source);
    }
  }

  private showInput(initialValue: string): void {
    this.replace(
      new TextSettingSubmenu(
        "install theme package",
        'enter "npm:…", "git:…", a URL, or a local package path; remote packages may run install scripts',
        initialValue,
        (value) => this.confirm(value.trim()),
        () => this.done(),
      ),
    );
  }
}

export class ThemePackagesSubmenu extends Container {
  private readonly packages: ThemePackagesConfig;
  private readonly done: (selectedValue?: string) => void;
  private current: Component;

  constructor(packages: ThemePackagesConfig, done: (selectedValue?: string) => void) {
    super();
    this.packages = packages;
    this.done = done;
    this.addChild(new Text(theme.bold(theme.fg("accent", "theme packages")), 0, 0));
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("muted", "install themes from a package source"), 0, 0));
    this.addChild(new Spacer(1));
    this.current = this.createList();
    this.addChild(this.current);
  }

  handleInput(data: string): void {
    this.current.handleInput?.(data);
  }

  private createList(): SettingsList {
    const configured = this.packages.packages();
    const items: SettingItem[] = [
      {
        id: "install-theme-package",
        label: "install package",
        description: "add an npm, Git, URL, or local package to the user package settings",
        currentValue: "open",
        submenu: (_currentValue) =>
          new ThemePackageInstallSubmenu(this.packages, (selectedValue) => {
            if (selectedValue === undefined) {
              this.showList();
              return;
            }
            this.done(selectedValue);
          }),
      },
      ...configured.map((source, index) => ({
        id: `theme-package-${index}`,
        label: packageSourceText(source),
        description: "configured package source",
        currentValue: "configured",
      })),
    ];
    return new SettingsList(
      items,
      Math.min(Math.max(items.length, 1), 8),
      getSettingsListTheme(),
      () => undefined,
      this.done,
      { enableSearch: true },
    );
  }

  private showList(): void {
    this.removeChild(this.current);
    this.current = this.createList();
    this.addChild(this.current);
  }
}

export function themePackagesSettingRow(packages: ThemePackagesConfig): SettingItem {
  return {
    id: "theme-packages",
    label: "theme packages",
    description: "install external themes from npm, Git, URL, or a local package",
    currentValue: packageCount(packages.packages()),
    submenu: (_currentValue, done) => new ThemePackagesSubmenu(packages, done),
  };
}
