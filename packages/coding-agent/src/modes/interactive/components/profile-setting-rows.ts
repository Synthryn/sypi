import type { SettingItem } from "@synthryn/sypi-tui";
import {
  getProfileField,
  profileFieldCatalog,
  setProfileField,
  type ProfileField,
} from "../../../core/profile-catalog.ts";
import { readProfileDocument, writeProfileDocument } from "../../../core/profile.ts";
import type { ProfileWorkspaceOptions } from "./profile-workspace.ts";
import {
  createProfileFieldEditor,
  formatProfileFieldValue,
  humanizeProfileField,
  profileFieldLabel,
} from "./profile-settings.ts";
import { profileSettingCategory, type SettingsCategory } from "./settings-catalog.ts";

export interface ProfileSettingRow {
  readonly item: SettingItem;
  readonly category: SettingsCategory;
}

export type ProfileSettingsSource = Pick<
  ProfileWorkspaceOptions,
  "agentDir" | "activeProfile" | "onNotice"
>;

function saveProfileField(
  source: ProfileSettingsSource,
  name: string,
  state: ProfileBodyState,
  field: ProfileField,
  value: unknown,
): Record<string, unknown> {
  const next = setProfileField(state.body, field.path, value);
  try {
    writeProfileDocument(source.agentDir, name, next);
  } catch (error: unknown) {
    source.onNotice(error instanceof Error ? error.message : String(error), "error");
    return state.body;
  }
  source.onNotice(`profile: saved ${field.path}`, "info");
  state.body = { ...next };
  return state.body;
}

interface ProfileBodyState {
  body: Record<string, unknown>;
}

function profileFieldItem(
  source: ProfileSettingsSource,
  name: string,
  state: ProfileBodyState,
  field: ProfileField,
): SettingItem {
  const value = getProfileField(state.body, field.path);
  const id = `profile:${field.path}`;
  const label = profileFieldLabel(field);
  const group = humanizeProfileField(field.block);
  const searchTerms = `profile ${field.path} ${field.description}`;
  const currentValue = formatProfileFieldValue(field, value);
  const save = (next: unknown): void => {
    saveProfileField(source, name, state, field, next);
  };
  const saveScalar = (next: string): void => {
    save(
      next === "inherit"
        ? undefined
        : field.kind === "boolean"
          ? next === "true"
          : field.kind === "number"
            ? Number(next)
            : next,
    );
  };

  if (field.kind === "boolean") {
    return {
      id,
      label,
      description: field.description,
      group,
      searchTerms,
      currentValue,
      onChange: saveScalar,
      submenu: (_current, done) =>
        createProfileFieldEditor({
          field,
          value,
          onNotice: source.onNotice,
          onSave: save,
          onDone: done,
          onCancel: () => done(),
        }),
    };
  }

  if (field.kind === "string" || field.kind === "number") {
    return {
      id,
      label,
      description: field.description,
      group,
      searchTerms,
      currentValue,
      onChange: saveScalar,
      submenu: (_current, done) =>
        createProfileFieldEditor({
          field,
          value,
          onNotice: source.onNotice,
          onSave: save,
          onDone: done,
          onCancel: () => done(),
        }),
    };
  }

  return {
    id,
    label,
    description: field.description || "structured profile value",
    group,
    searchTerms,
    currentValue,
    submenu: (_selectedValue, done) =>
      createProfileFieldEditor({
        field,
        value,
        onNotice: source.onNotice,
        onSave: save,
        onDone: done,
        onCancel: () => done(),
      }),
  };
}

/** Expose every typed profile field in the main board as a searchable row. */
export function profileSettingRows(source: ProfileSettingsSource): ProfileSettingRow[] {
  const name = source.activeProfile();
  const state: ProfileBodyState = {
    body: { ...readProfileDocument(source.agentDir, name) },
  };
  return profileFieldCatalog().map((field) => {
    const item = profileFieldItem(source, name, state, field);
    return { item, category: profileSettingCategory(item.id) };
  });
}
