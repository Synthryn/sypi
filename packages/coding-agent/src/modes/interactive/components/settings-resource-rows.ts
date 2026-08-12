import { Container, type SettingItem } from "@synthryn/sypi-tui";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import type { SettingsConfig } from "./settings-config.ts";

type ResourceKind = "skills" | "prompts" | "themes";

const RESOURCE_LABELS: Readonly<Record<ResourceKind, string>> = {
  skills: "skill search paths",
  prompts: "prompt template paths",
  themes: "theme search paths",
};

const RESOURCE_DESCRIPTIONS: Readonly<Record<ResourceKind, string>> = {
  skills: "additional folders scanned for skill files; built-in and package skills remain enabled",
  prompts: "additional folders scanned for reusable prompt templates",
  themes: "additional folders scanned for custom theme files",
};

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.trim().length > 0)
  );
}

class ResourcePathsSubmenu extends Container {
  private readonly editor: ExtensionEditorComponent;

  constructor(
    kind: ResourceKind,
    paths: readonly string[],
    resources: NonNullable<SettingsConfig["resources"]>,
    done: (selectedValue?: string) => void,
  ) {
    super();
    const label = RESOURCE_LABELS[kind];
    const setPaths = {
      skills: resources.setSkills,
      prompts: resources.setPrompts,
      themes: resources.setThemes,
    }[kind];
    this.editor = new ExtensionEditorComponent(
      resources.tui,
      resources.keybindings,
      `${label} (JSON)`,
      JSON.stringify(paths, null, 2),
      (value) => {
        try {
          const parsed: unknown = JSON.parse(value);
          if (!isStringArray(parsed)) {
            throw new Error("expected a JSON array of non-empty paths");
          }
          setPaths(parsed);
          resources.onNotice(`settings: ${label} saved - run /reload to apply`, "info");
          done(parsed.length === 0 ? "automatic" : `${parsed.length} configured`);
        } catch (error: unknown) {
          resources.onNotice(error instanceof Error ? error.message : String(error), "error");
        }
      },
      done,
      undefined,
      resources.externalEditorCommand,
    );
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput(data);
  }
}

function resourceRow(
  kind: ResourceKind,
  resources: NonNullable<SettingsConfig["resources"]>,
): SettingItem {
  const paths = resources[kind]();
  return {
    id: `${kind}-paths`,
    label: RESOURCE_LABELS[kind],
    description: RESOURCE_DESCRIPTIONS[kind],
    currentValue: paths.length === 0 ? "automatic" : `${paths.length} configured`,
    searchTerms: `${kind} paths folders directories resources json`,
    group: "resource paths",
    submenu: (_currentValue, done) =>
      new ResourcePathsSubmenu(kind, resources[kind](), resources, done),
  };
}

export function resourcePathSettingRows(
  resources: NonNullable<SettingsConfig["resources"]>,
): SettingItem[] {
  return [
    resourceRow("skills", resources),
    resourceRow("prompts", resources),
    resourceRow("themes", resources),
  ];
}
