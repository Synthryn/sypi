import { objectSetting, type SettingDefinition } from "../registry.ts";

/** Per-folder on/off choices: one entry per known folder, each true or false. */
export type FolderSwitches = Readonly<Record<string, boolean>>;

/**
 * A setting holding one on/off switch for each of `folders`. A folder the value leaves out keeps
 * its default; a name that is not one of `folders` is refused, so the setting never names a path
 * of its own.
 */
export function switchSetting(spec: {
  readonly id: string;
  readonly folders: readonly string[];
  readonly on: boolean;
  readonly description: string;
  readonly ui: SettingDefinition["ui"];
}): SettingDefinition<FolderSwitches> {
  return objectSetting<FolderSwitches>({
    id: spec.id,
    default: Object.fromEntries(spec.folders.map((folder) => [folder, spec.on])),
    description: spec.description,
    ui: spec.ui,
    parse(value) {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return { error: `must be a table of true or false per folder: ${spec.folders.join(", ")}` };
      const given = value as Record<string, unknown>;
      for (const [folder, chosen] of Object.entries(given)) {
        if (!spec.folders.includes(folder))
          return { error: `"${folder}" is not one of ${spec.folders.join(", ")}` };
        if (typeof chosen !== "boolean") return { error: `"${folder}" must be true or false` };
      }
      return {
        value: Object.fromEntries(
          spec.folders.map((folder) => [folder, (given[folder] as boolean | undefined) ?? spec.on]),
        ),
      };
    },
  });
}

/** The folders switched on, in `folders` order. */
export const chosenFolders = (switches: FolderSwitches, folders: readonly string[]): string[] =>
  folders.filter((folder) => switches[folder] === true);
