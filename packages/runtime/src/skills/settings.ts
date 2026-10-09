import { realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { isSkillName, MAX_SKILL_SELECTIONS } from "./discovery.ts";
import type { FieldProvenance, ResolvedSection } from "../profiles/resolve.ts";

export const MAX_SKILL_SETTINGS_BYTES = 64 * 1024;

export interface SkillSettingsValues {
  readonly selectedSkillIds: readonly string[];
  readonly enabled: Readonly<Record<string, boolean>>;
}

export interface SkillProjectSettings {
  readonly selectedSkillIds?: readonly string[];
  readonly enabled?: Readonly<Record<string, boolean>>;
}

export interface SkillSettingsSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly global: SkillSettingsValues;
  readonly projects: Readonly<Record<string, SkillProjectSettings>>;
}

export interface SkillSettingsPatch {
  readonly selectedSkillIds?: readonly string[];
  readonly enabled?: Readonly<Record<string, boolean>>;
}

export interface SkillSettingsClear {
  readonly selectedSkillIds?: boolean;
  readonly enabledSkillIds?: readonly string[];
}

export type SkillSettingsMutation =
  | { readonly status: "updated"; readonly snapshot: SkillSettingsSnapshot }
  | { readonly status: "unchanged"; readonly snapshot: SkillSettingsSnapshot }
  | { readonly status: "conflict"; readonly revision: number };

export type SkillSelectionSource =
  | { readonly kind: "cli" }
  | { readonly kind: "profile"; readonly profileId: string; readonly revision: string }
  | { readonly kind: "project" }
  | { readonly kind: "global" };

export type SkillEnablementSource = "project" | "global" | "default";

export interface EffectiveSkillSettings {
  readonly selectedSkillIds: readonly string[];
  readonly enabledSkillIds: readonly string[];
  readonly disabledSkillIds: readonly string[];
  readonly selectionSource: SkillSelectionSource;
  readonly enablement: Readonly<
    Record<string, { readonly enabled: boolean; readonly source: SkillEnablementSource }>
  >;
}

const EMPTY_SNAPSHOT: SkillSettingsSnapshot = Object.freeze({
  schemaVersion: 1,
  revision: 0,
  global: Object.freeze({ selectedSkillIds: Object.freeze([]), enabled: Object.freeze({}) }),
  projects: Object.freeze({}),
});

function record(value: unknown, label: string): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new TypeError(`${label} contains an unsupported field`);
}

function projectIdentity(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || resolve(value) !== value)
    throw new TypeError("Skill project identity must be a canonical absolute path");
  return value;
}

export function canonicalSkillProjectIdentity(workspaceDirectory: string): string {
  if (!isAbsolute(workspaceDirectory) || workspaceDirectory.includes("\0"))
    throw new TypeError("workspace directory must be an absolute path");
  return realpathSync(workspaceDirectory);
}

function skillIds(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_SKILL_SELECTIONS)
    throw new TypeError(`${label} must contain at most ${MAX_SKILL_SELECTIONS} Skill IDs`);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const id of value) {
    if (!isSkillName(id) || seen.has(id))
      throw new TypeError(`${label} contains an invalid or duplicate Skill ID`);
    seen.add(id);
    ids.push(id);
  }
  return Object.freeze(ids);
}

export function validateSkillIds(value: unknown, label = "selectedSkillIds"): readonly string[] {
  return skillIds(value, label);
}

function enabledMap(value: unknown, label: string): Readonly<Record<string, boolean>> {
  const input = record(value, label);
  const result: Record<string, boolean> = Object.create(null);
  const entries = Object.entries(input);
  if (entries.length > MAX_SKILL_SELECTIONS)
    throw new TypeError(`${label} contains too many Skill IDs`);
  for (const [id, enabled] of entries) {
    if (!isSkillName(id) || typeof enabled !== "boolean")
      throw new TypeError(`${label} contains an invalid Skill availability`);
    result[id] = enabled;
  }
  return Object.freeze(result);
}

function projectSettings(value: unknown, label: string): SkillProjectSettings {
  const input = record(value, label);
  exactKeys(input, ["selectedSkillIds", "enabled"], label);
  const selectedSkillIds = Object.hasOwn(input, "selectedSkillIds")
    ? skillIds(input["selectedSkillIds"], `${label}.selectedSkillIds`)
    : undefined;
  const enabled = Object.hasOwn(input, "enabled")
    ? enabledMap(input["enabled"], `${label}.enabled`)
    : undefined;
  if (selectedSkillIds === undefined && enabled === undefined)
    throw new TypeError(`${label} must contain an override`);
  return Object.freeze({
    ...(selectedSkillIds === undefined ? {} : { selectedSkillIds }),
    ...(enabled === undefined ? {} : { enabled }),
  });
}

function snapshot(value: unknown): SkillSettingsSnapshot {
  const input = record(value, "Skill settings");
  exactKeys(input, ["schemaVersion", "revision", "global", "projects"], "Skill settings");
  if (input["schemaVersion"] !== 1) throw new TypeError("unsupported Skill settings version");
  if (!Number.isSafeInteger(input["revision"]) || (input["revision"] as number) < 0)
    throw new TypeError("Skill settings revision must be a non-negative safe integer");

  const globalInput = record(input["global"], "global Skill settings");
  exactKeys(globalInput, ["selectedSkillIds", "enabled"], "global Skill settings");
  const global = Object.freeze({
    selectedSkillIds: skillIds(globalInput["selectedSkillIds"], "global.selectedSkillIds"),
    enabled: enabledMap(globalInput["enabled"], "global.enabled"),
  });

  const projectInput = record(input["projects"], "project Skill settings");
  const projects: Record<string, SkillProjectSettings> = Object.create(null);
  const projectEntries = Object.entries(projectInput);
  if (projectEntries.length > 256) throw new TypeError("too many project Skill settings");
  for (const [identity, entry] of projectEntries) {
    projectIdentity(identity);
    projects[identity] = projectSettings(entry, `project Skill settings for ${identity}`);
  }

  return Object.freeze({
    schemaVersion: 1,
    revision: input["revision"] as number,
    global,
    projects: Object.freeze(projects),
  });
}

function currentOrEmpty(value: unknown): SkillSettingsSnapshot {
  return value === undefined ? EMPTY_SNAPSHOT : snapshot(value);
}

function changedSnapshot(
  revision: number,
  global: SkillSettingsValues,
  projects: Readonly<Record<string, SkillProjectSettings>>,
): SkillSettingsSnapshot {
  if (revision === Number.MAX_SAFE_INTEGER)
    throw new RangeError("Skill settings revision is exhausted");
  return snapshot({ schemaVersion: 1, revision: revision + 1, global, projects });
}

export class SkillSettingsStore {
  readonly #path: string;

  constructor(input: { readonly rootDirectory: string; readonly workspaceDirectory: string }) {
    if (!isAbsolute(input.rootDirectory) || input.rootDirectory.includes("\0"))
      throw new TypeError("Skills settings root must be an absolute path");
    const directory = openPrivateSubdirectory(
      resolve(input.rootDirectory),
      input.workspaceDirectory,
      "skills",
    );
    this.#path = join(directory, "settings.json");
  }

  read(): SkillSettingsSnapshot {
    return currentOrEmpty(readPrivateJson(this.#path, MAX_SKILL_SETTINGS_BYTES));
  }

  withSnapshot<T>(action: (value: SkillSettingsSnapshot) => T): T {
    return withPrivateFileLock(this.#path, () => action(this.read()));
  }

  update(
    scope: "global" | "project",
    workspaceIdentity: string,
    expectedRevision: number,
    patch: SkillSettingsPatch,
  ): SkillSettingsMutation {
    projectIdentity(workspaceIdentity);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new TypeError("expected Skill settings revision must be a non-negative safe integer");
    const selectedSkillIds =
      patch.selectedSkillIds === undefined
        ? undefined
        : skillIds(patch.selectedSkillIds, "selectedSkillIds");
    const enabled = patch.enabled === undefined ? undefined : enabledMap(patch.enabled, "enabled");
    if (selectedSkillIds === undefined && enabled === undefined)
      throw new TypeError("Skill settings update is empty");

    return withPrivateFileLock(this.#path, () => {
      const current = this.read();
      if (current.revision !== expectedRevision)
        return { status: "conflict", revision: current.revision };
      const projects = { ...current.projects };
      let global = current.global;
      if (scope === "global") {
        global = Object.freeze({
          selectedSkillIds: selectedSkillIds ?? current.global.selectedSkillIds,
          enabled: Object.freeze({ ...current.global.enabled, ...enabled }),
        });
      } else {
        const previous = current.projects[workspaceIdentity] ?? {};
        projects[workspaceIdentity] = Object.freeze({
          ...(selectedSkillIds === undefined
            ? previous.selectedSkillIds === undefined
              ? {}
              : { selectedSkillIds: previous.selectedSkillIds }
            : { selectedSkillIds }),
          ...(enabled === undefined
            ? previous.enabled === undefined
              ? {}
              : { enabled: previous.enabled }
            : { enabled: Object.freeze({ ...previous.enabled, ...enabled }) }),
        });
      }
      const next = changedSnapshot(current.revision, global, projects);
      if (
        JSON.stringify(next.global) === JSON.stringify(current.global) &&
        JSON.stringify(next.projects) === JSON.stringify(current.projects)
      ) {
        return { status: "unchanged", snapshot: current };
      }
      writePrivateJsonAtomic(this.#path, next, MAX_SKILL_SETTINGS_BYTES);
      return { status: "updated", snapshot: next };
    });
  }

  clear(
    scope: "global" | "project",
    workspaceIdentity: string,
    expectedRevision: number,
    input: SkillSettingsClear,
  ): SkillSettingsMutation {
    projectIdentity(workspaceIdentity);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new TypeError("expected Skill settings revision must be a non-negative safe integer");
    if (input.selectedSkillIds !== undefined && !input.selectedSkillIds) {
      throw new TypeError("selectedSkillIds clear flag must be true");
    }
    const enabledSkillIds =
      input.enabledSkillIds === undefined
        ? undefined
        : skillIds(input.enabledSkillIds, "enabledSkillIds");
    if (input.selectedSkillIds === undefined && enabledSkillIds === undefined)
      throw new TypeError("Skill settings clear is empty");

    return withPrivateFileLock(this.#path, () => {
      const current = this.read();
      if (current.revision !== expectedRevision)
        return { status: "conflict", revision: current.revision };
      let global = current.global;
      const projects = { ...current.projects };
      if (scope === "global") {
        const nextEnabled = { ...current.global.enabled };
        for (const id of enabledSkillIds ?? []) Reflect.deleteProperty(nextEnabled, id);
        global = Object.freeze({
          selectedSkillIds:
            input.selectedSkillIds === true ? Object.freeze([]) : global.selectedSkillIds,
          enabled: Object.freeze(nextEnabled),
        });
      } else {
        const previous = current.projects[workspaceIdentity];
        if (previous) {
          let selected = previous.selectedSkillIds;
          if (input.selectedSkillIds === true) selected = undefined;
          let enabled = previous.enabled;
          if (enabled !== undefined && enabledSkillIds !== undefined) {
            const nextEnabled = { ...enabled };
            for (const id of enabledSkillIds) Reflect.deleteProperty(nextEnabled, id);
            enabled =
              Object.keys(nextEnabled).length === 0 ? undefined : Object.freeze(nextEnabled);
          }
          if (selected === undefined && enabled === undefined) {
            Reflect.deleteProperty(projects, workspaceIdentity);
          } else {
            projects[workspaceIdentity] = Object.freeze({
              ...(selected === undefined ? {} : { selectedSkillIds: selected }),
              ...(enabled === undefined ? {} : { enabled }),
            });
          }
        }
      }
      const next = changedSnapshot(current.revision, global, projects);
      if (
        JSON.stringify(next.global) === JSON.stringify(current.global) &&
        JSON.stringify(next.projects) === JSON.stringify(current.projects)
      ) {
        return { status: "unchanged", snapshot: current };
      }
      writePrivateJsonAtomic(this.#path, next, MAX_SKILL_SETTINGS_BYTES);
      return { status: "updated", snapshot: next };
    });
  }
}

export function resolveEffectiveSkillSettings(input: {
  readonly snapshot: SkillSettingsSnapshot;
  readonly workspaceIdentity: string;
  readonly profileId: string;
  readonly profileRevision: string;
  readonly profileSkills: ResolvedSection;
  readonly cliSelection?: readonly string[];
  readonly availabilitySkillIds?: readonly string[];
}): EffectiveSkillSettings {
  const projectIdentityValue = projectIdentity(input.workspaceIdentity);
  const project = input.snapshot.projects[projectIdentityValue];
  const profileValue = input.profileSkills.values["selectedSkillIds"];
  const hasProfileSelection = Object.hasOwn(input.profileSkills.values, "selectedSkillIds");
  let ids: readonly string[];
  let selectionSource: SkillSelectionSource;
  if (input.cliSelection !== undefined) {
    ids = skillIds(input.cliSelection, "CLI selectedSkillIds");
    selectionSource = { kind: "cli" };
  } else if (hasProfileSelection) {
    ids = skillIds(profileValue, "profile selectedSkillIds");
    const provenance: FieldProvenance | undefined =
      input.profileSkills.provenance["/selectedSkillIds"];
    selectionSource = provenance?.profileId
      ? { kind: "profile", profileId: provenance.profileId, revision: provenance.revision }
      : { kind: "profile", profileId: input.profileId, revision: input.profileRevision };
  } else if (project?.selectedSkillIds !== undefined) {
    ids = project.selectedSkillIds;
    selectionSource = { kind: "project" };
  } else {
    ids = input.snapshot.global.selectedSkillIds;
    selectionSource = { kind: "global" };
  }

  const candidates = new Set(ids);
  for (const id of input.availabilitySkillIds ?? []) {
    if (!isSkillName(id)) throw new TypeError("invalid Skill availability ID");
    candidates.add(id);
  }
  const selected = new Set(ids);
  const enablement: Record<string, { enabled: boolean; source: SkillEnablementSource }> =
    Object.create(null);
  const enabledSkillIds: string[] = [];
  const disabledSkillIds: string[] = [];
  for (const id of candidates) {
    if (project?.enabled && Object.hasOwn(project.enabled, id)) {
      enablement[id] = { enabled: project.enabled[id] as boolean, source: "project" };
    } else if (Object.hasOwn(input.snapshot.global.enabled, id)) {
      enablement[id] = { enabled: input.snapshot.global.enabled[id] as boolean, source: "global" };
    } else {
      enablement[id] = { enabled: true, source: "default" };
    }
    if (selected.has(id)) {
      if (enablement[id]?.enabled) enabledSkillIds.push(id);
      else disabledSkillIds.push(id);
    }
  }
  return Object.freeze({
    selectedSkillIds: ids,
    enabledSkillIds: Object.freeze(enabledSkillIds),
    disabledSkillIds: Object.freeze(disabledSkillIds),
    selectionSource: Object.freeze(selectionSource),
    enablement: Object.freeze(enablement),
  });
}
