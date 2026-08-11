import { Container, SettingsList, Spacer, Text, type SettingItem } from "@synthryn/sypi-tui";
import type { PackageSource } from "../../../core/settings-manager.ts";
import type { ExtensionSummary } from "../../../core/extensions/runner.ts";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import type { SettingsConfig } from "./settings-config.ts";

/** Registry view of the extensions loaded in this session. */
class InstalledExtensionsSubmenu extends Container {
  private readonly list: SettingsList | undefined;

  constructor(installed: readonly ExtensionSummary[], done: () => void) {
    super();
    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("accent", theme.bold("loaded extensions")), 1, 0));
    this.addChild(new Spacer(1));
    if (installed.length === 0) {
      this.addChild(new Text(theme.fg("dim", "no extensions loaded"), 1, 0));
      this.list = undefined;
    } else {
      const items = installed.map((summary, index) => ({
        id: `installed-extension-${index}`,
        label: summary.name,
        description: [summary.description, summary.source]
          .filter((part): part is string => part !== "")
          .join(" · "),
        currentValue: "loaded",
        searchTerms: `${summary.source} ${summary.path}`,
      }));
      this.list = new SettingsList(items, 6, getSettingsListTheme(), () => undefined, done, {
        enableSearch: true,
      });
      this.addChild(this.list);
    }
    this.addChild(new Spacer(1));
  }

  handleInput(data: string): void {
    this.list?.handleInput(data);
  }
}

function isPackageSourceList(value: unknown): value is PackageSource[] {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    if (typeof entry === "string") return entry.trim() !== "";
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      const source = (entry as { source?: unknown }).source;
      return typeof source === "string" && source.trim() !== "";
    }
    return false;
  });
}

/**
 * JSON document editor for the package sources that install extensions.
 * Submitting parses and validates the document, then persists it through the
 * host seam so the next reload picks the new package set up.
 */
class ExtensionPackagesSubmenu extends Container {
  private readonly editor: ExtensionEditorComponent;

  constructor(extensions: NonNullable<SettingsConfig["extensions"]>, done: () => void) {
    super();
    this.editor = new ExtensionEditorComponent(
      extensions.tui,
      extensions.keybindings,
      "extension packages (JSON)",
      JSON.stringify(extensions.packages(), null, 2),
      (value) => {
        try {
          const parsed: unknown = JSON.parse(value);
          if (!isPackageSourceList(parsed)) {
            throw new Error("expected a JSON array of package sources");
          }
          extensions.setPackages(parsed);
          extensions.onNotice("extensions: package sources saved - run /reload to apply", "info");
          done();
        } catch (error) {
          extensions.onNotice(error instanceof Error ? error.message : String(error), "error");
        }
      },
      done,
      undefined,
      extensions.externalEditorCommand,
    );
    this.addChild(
      new Text(
        theme.fg(
          "dim",
          'array of strings or objects: "npm:…", "git:…", or a local path; save, then run /reload',
        ),
        1,
        0,
      ),
    );
    this.addChild(new Spacer(1));
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput(data);
  }
}

/**
 * Registry and package-source rows. Re-derived on every rebuild so the
 * installed and package counts stay current while the pane is open.
 */
export function extensionSettingRows(
  extensions: NonNullable<SettingsConfig["extensions"]>,
): SettingItem[] {
  return [
    {
      id: "installed-extensions",
      label: "loaded extensions",
      description: "extension packages loaded in this session, including bundled core packages",
      currentValue: `${extensions.installed.length} loaded`,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new InstalledExtensionsSubmenu(extensions.installed, () => done()),
    },
    {
      id: "extension-packages",
      label: "extension packages",
      description: "package sources that install extensions, as a JSON document",
      currentValue: `${extensions.packages().length} package${extensions.packages().length === 1 ? "" : "s"}`,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new ExtensionPackagesSubmenu(extensions, () => done()),
    },
  ];
}
