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
  formatProfileFieldValue,
  humanizeProfileField,
  ProfileJsonValueSubmenu,
} from "./profile-settings.ts";
import { TextSettingSubmenu } from "./settings-submenus.ts";
import { profileSettingCategory, type SettingsCategory } from "./settings-catalog.ts";

export interface ProfileSettingRow {
  readonly item: SettingItem;
  readonly category: SettingsCategory;
}

export type ProfileSettingsSource = Pick<
  ProfileWorkspaceOptions,
  "agentDir" | "activeProfile" | "editor" | "onNotice"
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
  const label = humanizeProfileField(field.leaf);
  const group = `profile / ${humanizeProfileField(field.block)}`;
  const searchTerms = `profile ${field.path} ${field.description}`;
  const currentValue = formatProfileFieldValue(field, value);
  const save = (next: unknown): void => {
    saveProfileField(source, name, state, field, next);
  };

  if (field.kind === "boolean") {
    return {
      id,
      label,
      description: field.description,
      group,
      searchTerms,
      currentValue,
      values: ["inherit", "true", "false"],
      onChange: (next) => save(next === "inherit" ? undefined : next === "true"),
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
      submenu: (selectedValue, done) =>
        new TextSettingSubmenu(
          `profile / ${field.path}`,
          `${field.description}; empty restores inherit`,
          selectedValue === "inherit" ? "" : selectedValue,
          (text) => {
            const trimmed = text.trim();
            if (trimmed === "") {
              done("inherit");
              return;
            }
            if (field.kind === "number" && !Number.isFinite(Number(trimmed))) {
              source.onNotice(`profile: ${field.path} must be a finite number`, "warning");
              return;
            }
            done(trimmed);
          },
          () => done(),
        ),
      onChange: (next) =>
        save(next === "inherit" ? undefined : field.kind === "number" ? Number(next) : next),
    };
  }

  return {
    id,
    label,
    description: field.description || "structured profile value; edit as JSON",
    group,
    searchTerms,
    currentValue,
    submenu: (_selectedValue, done) =>
      new ProfileJsonValueSubmenu(
        field,
        getProfileField(state.body, field.path),
        {
          agentDir: source.agentDir,
          name,
          editor: source.editor,
          onNotice: source.onNotice,
          onClose: () => undefined,
        },
        (next) => {
          save(next);
          done(formatProfileFieldValue(field, next));
        },
        () => done(),
      ),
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
