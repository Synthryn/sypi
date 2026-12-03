import { isRecord } from "../files.ts";
import { objectSetting, sensitive, textSetting, type SettingDefinition } from "../registry.ts";

/** A model, its account and a reasoning effort kept under a name; `label` is only for display. */
export interface ModelPreset {
  readonly credential: string;
  readonly model: string;
  readonly label: string;
  /** The reasoning effort the preset switches to; empty leaves the model's own. */
  readonly effort: string;
}

export type ModelPresets = Readonly<Record<string, ModelPreset>>;

/** Names are typed after `/preset`, so they are one word. */
export const PRESET_NAME = /^[A-Za-z0-9_.-]{1,32}$/u;

const FIELDS = ["credential", "model", "label", "effort"];

export const modelPresets = sensitive(
  objectSetting<ModelPresets>({
    id: "model.presets",
    default: {},
    description:
      "Named model and reasoning-effort pairs. /preset <name> or the Presets list of the model page switches to one; the model page saves and deletes them.",
    ui: { tab: "Models", group: "Presets", label: "Model presets" },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of presets by name" };
      const presets: Record<string, ModelPreset> = {};
      for (const [name, preset] of Object.entries(value)) {
        if (!PRESET_NAME.test(name)) return { error: `"${name}" is not a one-word preset name` };
        if (!isRecord(preset) || Object.keys(preset).some((key) => !FIELDS.includes(key)))
          return { error: `${name} must be a table of credential, model, label and effort` };
        const { credential = "", model = "", label = "", effort = "" } = preset;
        if (
          typeof credential !== "string" ||
          typeof model !== "string" ||
          typeof label !== "string" ||
          typeof effort !== "string"
        )
          return { error: `${name}: credential, model, label and effort must be text` };
        if (credential === "" || model === "")
          return { error: `${name}: credential and model are both needed` };
        if (!/^[A-Za-z0-9_.-]{0,32}$/u.test(effort))
          return { error: `${name}: effort must be a short word such as high` };
        presets[name] = { credential, model, label, effort };
      }
      return { value: presets };
    },
  }),
);

const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `model.${key}`,
    default: value,
    description,
    ui: { tab: "Models", group: "Presets", label },
  });
const groupTitle = text(
  "presetsTitle",
  "Presets",
  "List title",
  "Heading of the presets in the model page.",
);
const saveLabel = text(
  "presetSave",
  'Save "{name}" as a preset',
  "Save row",
  "Row that keeps the model and effort in use under the name typed in the model page; {name} is replaced.",
);
const updateLabel = text(
  "presetUpdate",
  'Update preset "{name}"',
  "Update row",
  "Row that replaces a preset with the model and effort in use; {name} is replaced.",
);
const deleteLabel = text(
  "presetDelete",
  'Delete preset "{name}"',
  "Delete row",
  "Row that removes the preset named by the text typed in the model page; {name} is replaced.",
);
const unknownLabel = text(
  "presetUnknown",
  "No preset named {name}",
  "Unknown preset",
  "Said when /preset names a preset that is not saved; {name} is replaced.",
);
const unavailableLabel = text(
  "presetUnavailable",
  "{name} needs {model}, which is not available now",
  "Unavailable preset",
  "Said when a preset's model is no longer offered; {name} and {model} are replaced.",
);

export const MODEL_PRESET_SETTINGS: readonly SettingDefinition[] = [
  modelPresets,
  groupTitle,
  saveLabel,
  updateLabel,
  deleteLabel,
  unknownLabel,
  unavailableLabel,
] as readonly SettingDefinition[];

export interface ModelPresetsConfig {
  readonly presets: ModelPresets;
  readonly title: string;
  readonly saveLabel: string;
  readonly updateLabel: string;
  readonly deleteLabel: string;
  readonly unknown: string;
  readonly unavailable: string;
}

export function modelPresetsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelPresetsConfig {
  return {
    presets: get(modelPresets),
    title: get(groupTitle),
    saveLabel: get(saveLabel),
    updateLabel: get(updateLabel),
    deleteLabel: get(deleteLabel),
    unknown: get(unknownLabel),
    unavailable: get(unavailableLabel),
  };
}
