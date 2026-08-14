import { Container, SettingsList, Spacer, Text, type SettingItem } from "@synthryn/sypi-tui";
import { readSeedCatalog, type IndexEntry } from "../../../core/catalog/index.ts";
import type { PackageSource } from "../../../core/settings-manager.ts";
import type { ExtensionSummary } from "../../../core/extensions/runner.ts";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import type { SettingsConfig } from "./settings-config.ts";

type ExtensionTier = "core" | "optional" | "third-party";

const EXTENSION_CATALOG_BY_NAME = new Map<string, IndexEntry>(
  readSeedCatalog().extensions.flatMap((entry) => {
    const packageBaseName = entry.extension.split("/").at(-1);
    return [
      [entry.extension, entry] as const,
      [entry.name, entry] as const,
      ...(packageBaseName === undefined ? [] : [[packageBaseName, entry] as const]),
    ];
  }),
);

function hasPathSegment(value: string, ...segments: string[]): boolean {
  const normalized = `/${value.replaceAll("\\", "/").replace(/^\/+|\/+$/gu, "")}/`.toLowerCase();
  return normalized.includes(`/${segments.map((segment) => segment.toLowerCase()).join("/")}/`);
}

function extensionTier(summary: ExtensionSummary): ExtensionTier {
  const catalogEntry = EXTENSION_CATALOG_BY_NAME.get(summary.name);
  if (
    catalogEntry?.core === true ||
    summary.path.startsWith("<inline:") ||
    hasPathSegment(summary.path, "bundled-extensions") ||
    hasPathSegment(summary.source, "bundled-extensions") ||
    hasPathSegment(summary.path, "packages", "extensions", "core")
  ) {
    return "core";
  }
  if (
    catalogEntry?.official === true ||
    hasPathSegment(summary.path, "packages", "extensions", "optional")
  ) {
    return "optional";
  }
  return "third-party";
}

const EXTENSION_TIERS: readonly ExtensionTier[] = ["core", "optional", "third-party"];

function groupedExtensionItems(installed: readonly ExtensionSummary[]): SettingItem[] {
  const groups = new Map<ExtensionTier, ExtensionSummary[]>();
  for (const summary of installed) {
    const tier = extensionTier(summary);
    const entries = groups.get(tier) ?? [];
    entries.push(summary);
    groups.set(tier, entries);
  }

  return EXTENSION_TIERS.flatMap((tier) => {
    const entries = groups.get(tier) ?? [];
    return entries.map((summary, index) => ({
      id: `installed-extension-${tier}-${index}`,
      label: summary.name,
      description: [summary.description, summary.source]
        .filter((part): part is string => part !== "")
        .join(" · "),
      currentValue: "loaded",
      group: tier,
      searchTerms: `${tier} ${summary.source} ${summary.path}`,
    }));
  });
}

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
      this.list = new SettingsList(
        groupedExtensionItems(installed),
        6,
        getSettingsListTheme(),
        () => undefined,
        done,
        {
          enableSearch: true,
          groupSpacing: 1,
        },
      );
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
      description: "extension packages loaded in this session, grouped by ownership",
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
