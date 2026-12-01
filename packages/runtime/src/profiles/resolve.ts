import {
  normalizePluginModuleExpansion,
  normalizeSidebarRailWidths,
} from "./appearance-settings.ts";
import { isProfilePluginPackages } from "./plugin-packages.ts";
import { CONTEXT_SCHEMA, DEFAULT_CONTEXT_SETTINGS, contextSettings } from "./context-settings.ts";
import { isPluginExecutionOrder } from "./plugin-order.ts";
import { isUnattendedRuns } from "./unattended.ts";
import {
  isPluginHostSelections,
  isPluginProviderChoice,
  isPluginSlotSelections,
} from "../../../protocol/src/plugin-customization-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { isSkillName, MAX_SKILL_SELECTIONS } from "../skills/discovery.ts";

// Internal resolution DTOs, not an editable or persisted profile format.
const CONFIGURATION_SECTIONS = [
  "authReferences",
  "appearance",
  "permissionRequests",
  "pluginConfiguration",
] as const;

export const PROFILE_SECTIONS = [
  ...CONFIGURATION_SECTIONS,
  "instructions",
  "skills",
  "context",
] as const;

type ConfigurationSection = (typeof CONFIGURATION_SECTIONS)[number];
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];
export type FieldSchema = (
  | { readonly kind: "string" | "number" | "boolean"; readonly binding?: "credential" | "model" }
  | { readonly kind: "object"; readonly fields: Readonly<Record<string, FieldSchema>> }
  | { readonly kind: "array"; readonly item: FieldSchema }
  | { readonly kind: "collection"; readonly fields: Readonly<Record<string, FieldSchema>> }
  | { readonly kind: "namespaces" }
  | { readonly kind: "customization"; readonly selection: "provider" | "layout" }
) & { readonly nullable?: boolean; readonly required?: boolean };
export type SectionSchemas = Readonly<
  Record<ConfigurationSection, FieldSchema & { readonly kind: "object" | "namespaces" }>
>;

const INSTRUCTIONS_SCHEMA: FieldSchema = {
  kind: "object",
  fields: { text: { kind: "string", required: true } },
};
const EMPTY_INSTRUCTIONS: ControlObject = { text: "" };
const SKILLS_SCHEMA: FieldSchema = {
  kind: "object",
  fields: { selectedSkillIds: { kind: "array", item: { kind: "string" } } },
};
const EMPTY_SKILLS: ControlObject = {};

export const REMOVE = Symbol("remove profile field");
interface PatchObject {
  readonly [field: string]: PatchValue | undefined;
}
export type PatchValue = ControlValue | PatchObject | typeof REMOVE | CollectionUpdate;
type CollectionOperation =
  | { readonly kind: "remove"; readonly id: string }
  | { readonly kind: "enable"; readonly id: string; readonly enabled: boolean }
  | { readonly kind: "override"; readonly id: string; readonly values: PatchObject };
interface CollectionUpdate {
  readonly operations: readonly CollectionOperation[];
}
export interface FieldProvenance {
  readonly kind: "builtin" | "configured" | "saved" | "draft";
  readonly profileId: string | null;
  readonly revision: string;
  readonly state: "value" | "removed";
}
export interface ResolvedSection {
  readonly values: ControlObject;
  readonly provenance: Readonly<Record<string, FieldProvenance>>;
}
export type SectionSource =
  | { readonly kind: "follow"; readonly profileId: string; readonly section: ProfileSection }
  | { readonly kind: "snapshot"; readonly section: ResolvedSection }
  | { readonly kind: "none" };
export interface SectionDefinition {
  readonly source?: SectionSource;
  readonly local?: PatchObject;
}
export interface ProfileDefinition {
  readonly id: string;
  readonly displayName: string;
  readonly revision: string;
  readonly sections: Readonly<Partial<Record<ProfileSection, SectionDefinition>>>;
}
export type ProfileEntry =
  | { readonly status: "available"; readonly definition: ProfileDefinition }
  | { readonly status: "deleted" }
  | { readonly status: "corrupt" }
  | { readonly status: "unreadable" };
export interface ProfileDraft {
  readonly revision: string;
  readonly sections: Readonly<Partial<Record<ProfileSection, SectionDefinition>>>;
}
export interface ResolutionInput {
  readonly profileId: string;
  readonly profiles: ReadonlyMap<string, ProfileEntry>;
  readonly schemas: SectionSchemas;
  readonly builtin: {
    readonly revision: string;
    readonly sections: Readonly<Record<ConfigurationSection, ControlObject>>;
  };
  readonly configured?: {
    readonly revision: string;
    readonly sections: Readonly<Partial<Record<ConfigurationSection, PatchObject>>>;
  };
  readonly bindings: Readonly<Record<"credential" | "model", ReadonlySet<string>>>;
  readonly draft?: ProfileDraft;
  /**
   * `omit` drops saved or inherited references to bindings that are not configured now, so
   * the profile can still be viewed and repaired. Draft edits naming them stay invalid, and
   * admission keeps the default `refuse`.
   */
  readonly unavailableBindings?: "refuse" | "omit";
}
interface ProfileWarning {
  readonly profileId: string;
  readonly section: ProfileSection;
  readonly reason: "deleted-source";
}
export interface ResolvedProfile {
  readonly profileId: string;
  readonly sections: Readonly<Record<ProfileSection, ResolvedSection>>;
  readonly warnings: readonly ProfileWarning[];
  readonly draftError?: string;
}

function object(value: unknown): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    throw new TypeError("expected a configuration object");
  }
  return value as Record<string, unknown>;
}

function copyJson(value: unknown, depth = 0): ControlValue {
  if (depth > 64) throw new TypeError("configuration nesting exceeds 64");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => copyJson(item, depth + 1));
  const result: Record<string, ControlValue> = Object.create(null);
  for (const [key, item] of Object.entries(object(value))) result[key] = copyJson(item, depth + 1);
  return result;
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function pointer(path: string, field: string): string {
  return `${path}/${field.replace(/~/gu, "~0").replace(/\//gu, "~1")}`;
}
function clearProvenance(provenance: Record<string, FieldProvenance>, path: string): void {
  for (const key of Object.keys(provenance))
    if (key === path || key.startsWith(`${path}/`)) Reflect.deleteProperty(provenance, key);
}

function merge(
  schema: FieldSchema,
  previous: ControlValue | undefined,
  patch: unknown,
  path: string,
  provenance: Record<string, FieldProvenance>,
  source: FieldProvenance,
  orphaned?: Set<string>,
): ControlValue | undefined {
  if (patch === REMOVE) {
    clearProvenance(provenance, path);
    provenance[path] = { ...source, state: "removed" };
    return undefined;
  }
  if (patch === null) {
    if (!schema.nullable) throw new TypeError(`null is not permitted at ${path}`);
    clearProvenance(provenance, path);
    provenance[path] = source;
    return null;
  }
  if (schema.kind === "object" || schema.kind === "namespaces") {
    const fields = object(patch);
    const result = Object.assign(
      Object.create(null),
      previous === null || previous === undefined ? {} : object(previous),
    ) as Record<string, ControlValue>;
    if (previous === null) clearProvenance(provenance, path);
    for (const [key, item] of Object.entries(fields)) {
      if (item === undefined) throw new TypeError(`explicit undefined at ${pointer(path, key)}`);
      const childPath = pointer(path, key);
      if (schema.kind === "namespaces") {
        clearProvenance(provenance, childPath);
        if (item === REMOVE) {
          Reflect.deleteProperty(result, key);
          provenance[childPath] = { ...source, state: "removed" };
        } else {
          result[key] = copyJson(item);
          provenance[childPath] = source;
        }
      } else {
        if (!Object.hasOwn(schema.fields, key))
          throw new TypeError(`unknown core field ${childPath}`);
        const childSchema = schema.fields[key];
        if (!childSchema) throw new TypeError(`missing declared schema ${childPath}`);
        const merged = merge(
          childSchema,
          result[key],
          item,
          childPath,
          provenance,
          source,
          orphaned,
        );
        if (merged === undefined) Reflect.deleteProperty(result, key);
        else result[key] = merged;
      }
    }
    if (Object.keys(fields).length === 0 && Object.keys(result).length === 0)
      provenance[path] = source;
    else Reflect.deleteProperty(provenance, path);
    return result;
  }
  if (schema.kind === "collection" && !Array.isArray(patch)) {
    const operations = object(patch);
    if (Object.keys(operations).length !== 1 || !Array.isArray(operations["operations"]))
      throw new TypeError(`expected collection operations at ${path}`);
    const items = (
      previous === undefined || previous === null ? [] : copyJson(previous)
    ) as ControlObject[];
    if (!Array.isArray(items)) throw new TypeError(`expected collection at ${path}`);
    const itemSchema: FieldSchema = { kind: "object", fields: schema.fields };
    const initialIds = new Set(items.map((item) => item["id"]));
    for (const raw of operations["operations"]) {
      const operation = object(raw);
      const id = operation["id"];
      if (typeof id !== "string" || id.length === 0)
        throw new TypeError(`invalid collection id at ${path}`);
      const index = items.findIndex((item) => item["id"] === id);
      const itemPath = pointer(path, id);
      const kind = operation["kind"];
      if (kind !== "remove" && kind !== "enable" && kind !== "override")
        throw new TypeError(`unknown collection operation at ${itemPath}`);
      if (Object.keys(operation).length !== (kind === "remove" ? 2 : 3))
        throw new TypeError(`invalid ${kind} at ${itemPath}`);
      if (kind === "enable" && typeof operation["enabled"] !== "boolean")
        throw new TypeError(`invalid enable at ${itemPath}`);
      const values = kind === "override" ? object(operation["values"]) : undefined;
      if (values && (Object.hasOwn(values, "id") || Object.hasOwn(values, "enabled")))
        throw new TypeError(`identity or enable override at ${itemPath}`);
      if (index < 0) {
        // Saved operations can lose their targets only along the explicit deletion fallback.
        // A draft may retain those targets, but cannot introduce unrelated missing IDs.
        if (!orphaned || initialIds.has(id) || (source.kind !== "saved" && !orphaned.has(itemPath)))
          throw new TypeError(`invalid ${kind} at ${itemPath}`);
        if (values) {
          const checked = merge(
            itemSchema,
            undefined,
            values,
            itemPath,
            Object.create(null),
            source,
          );
          validate(itemSchema, checked, itemPath, undefined, false);
        }
        orphaned.add(itemPath);
        if (kind === "remove") provenance[itemPath] = { ...source, state: "removed" };
        continue;
      }
      Reflect.deleteProperty(provenance, path);
      if (kind === "remove") {
        items.splice(index, 1);
        clearProvenance(provenance, itemPath);
        provenance[itemPath] = { ...source, state: "removed" };
      } else {
        items[index] = merge(
          itemSchema,
          items[index],
          kind === "enable" ? { enabled: operation["enabled"] } : values,
          itemPath,
          provenance,
          source,
          orphaned,
        ) as ControlObject;
      }
    }
    return items;
  }
  const copied = copyJson(patch);
  clearProvenance(provenance, path);
  // Collection provenance uses stable IDs, never shifting array offsets.
  if (schema.kind === "collection" && Array.isArray(copied)) {
    if (copied.length === 0) provenance[path] = source;
    for (const item of copied) {
      const fields = object(item);
      if (typeof fields["id"] !== "string") throw new TypeError(`invalid collection id at ${path}`);
      merge(
        { kind: "object", fields: schema.fields },
        undefined,
        item,
        pointer(path, fields["id"]),
        provenance,
        source,
      );
    }
  } else provenance[path] = source;
  return copied;
}

function validate(
  schema: FieldSchema,
  value: ControlValue | undefined,
  path: string,
  bindings: ResolutionInput["bindings"] | undefined,
  complete = true,
): void {
  if (value === undefined) {
    if (complete && schema.required) throw new TypeError(`required field missing at ${path}`);
    return;
  }
  if (value === null) {
    if (!schema.nullable) throw new TypeError(`null is not permitted at ${path}`);
    return;
  }
  if (schema.kind === "object") {
    const fields = object(value);
    for (const key of Object.keys(fields))
      if (!Object.hasOwn(schema.fields, key))
        throw new TypeError(`unknown core field ${pointer(path, key)}`);
    for (const [key, childSchema] of Object.entries(schema.fields))
      validate(
        childSchema,
        fields[key] as ControlValue | undefined,
        pointer(path, key),
        bindings,
        complete,
      );
    if (schema === SKILLS_SCHEMA && fields["selectedSkillIds"] !== undefined) {
      const ids = fields["selectedSkillIds"];
      if (
        !Array.isArray(ids) ||
        ids.length > MAX_SKILL_SELECTIONS ||
        ids.some((id) => !isSkillName(id)) ||
        new Set(ids).size !== ids.length
      ) {
        throw new TypeError("invalid or duplicate selected Skill IDs");
      }
    }
  } else if (schema.kind === "namespaces") {
    const namespaces = object(value);
    copyJson(namespaces);
    if (
      Object.hasOwn(namespaces, "hostPackages") &&
      !isProfilePluginPackages(namespaces["hostPackages"])
    )
      throw new TypeError("invalid host-owned plugin packages");
    if (
      Object.hasOwn(namespaces, "hostSelections") &&
      !isPluginHostSelections(namespaces["hostSelections"])
    )
      throw new TypeError("invalid host-owned plugin selections");
    if (
      Object.hasOwn(namespaces, "hostUnattended") &&
      !isUnattendedRuns(namespaces["hostUnattended"])
    )
      throw new TypeError("invalid host-owned unattended run settings");
    if (
      Object.hasOwn(namespaces, "hostExecutionOrder") &&
      !isPluginExecutionOrder(namespaces["hostExecutionOrder"])
    )
      throw new TypeError("invalid host-owned plugin execution order");
  } else if (schema.kind === "customization") {
    if (
      !(schema.selection === "provider"
        ? isPluginProviderChoice(value)
        : isPluginSlotSelections(value))
    )
      throw new TypeError(`invalid customization at ${path}`);
  } else if (schema.kind === "array" || schema.kind === "collection") {
    if (!Array.isArray(value)) throw new TypeError(`expected array at ${path}`);
    const ids = new Set<string>();
    for (const [index, item] of value.entries()) {
      if (schema.kind === "array")
        validate(schema.item, item, pointer(path, String(index)), bindings, complete);
      else {
        const id = object(item)["id"];
        if (typeof id !== "string" || id.length === 0 || ids.has(id))
          throw new TypeError(`invalid or duplicate collection id at ${path}`);
        ids.add(id);
        validate(
          { kind: "object", fields: schema.fields },
          item,
          pointer(path, id),
          bindings,
          complete,
        );
      }
    }
  } else {
    if (typeof value !== schema.kind) throw new TypeError(`expected ${schema.kind} at ${path}`);
    if (
      complete &&
      schema.binding &&
      (typeof value !== "string" || !bindings?.[schema.binding].has(value))
    )
      throw new TypeError(`unavailable ${schema.binding} binding at ${path}`);
  }
}

function removeValue(values: ControlObject, path: string): void {
  const fields = path
    .slice(1)
    .split("/")
    .map((field) => field.replace(/~1/gu, "/").replace(/~0/gu, "~"));
  let parent: unknown = values;
  for (const field of fields.slice(0, -1)) {
    parent = Array.isArray(parent)
      ? parent.find((item: unknown) => object(item)["id"] === field)
      : object(parent)[field];
    if (parent === undefined || parent === null) return;
  }
  const last = fields.at(-1);
  if (last === undefined) return;
  if (Array.isArray(parent)) {
    const index = parent.findIndex((item: unknown) => object(item)["id"] === last);
    if (index >= 0) parent.splice(index, 1);
  } else Reflect.deleteProperty(object(parent), last);
}

function checkSections(sections: ProfileDefinition["sections"]): void {
  for (const key of Object.keys(sections))
    if (!PROFILE_SECTIONS.includes(key as ProfileSection))
      throw new TypeError(`unknown core section ${key}`);
}

function resolveCandidate(input: ResolutionInput, draft?: ProfileDraft): ResolvedProfile {
  const warnings: ProfileWarning[] = [];
  const active = new Set<string>();
  if (draft) checkSections(draft.sections);
  const resolveSection = (profileId: string, section: ProfileSection): ResolvedSection => {
    const edge = JSON.stringify([profileId, section]);
    if (active.has(edge))
      throw new TypeError(`section inheritance cycle at ${profileId}/${section}`);
    active.add(edge);
    try {
      const entry = input.profiles.get(profileId);
      if (!entry || entry.status === "corrupt" || entry.status === "unreadable")
        throw new TypeError(`profile ${profileId} is ${entry?.status ?? "missing"}`);
      const profile = entry.status === "available" ? entry.definition : undefined;
      if (profile) {
        if (profile.id !== profileId)
          throw new TypeError(`profile identity mismatch for ${profileId}`);
        checkSections(profile.sections);
      }
      const saved = profile?.sections[section];
      const currentDraft =
        profile && profileId === input.profileId ? draft?.sections[section] : undefined;
      const source = currentDraft?.source ?? saved?.source;
      const snapshot = source?.kind === "snapshot" ? source.section : undefined;
      const schema =
        section === "instructions"
          ? INSTRUCTIONS_SCHEMA
          : section === "skills"
            ? SKILLS_SCHEMA
            : section === "context"
              ? CONTEXT_SCHEMA
              : input.schemas[section];
      const provenance: Record<string, FieldProvenance> = Object.create(null);
      let values = snapshot
        ? (copyJson(
            section === "appearance"
              ? {
                  ...snapshot.values,
                  ...(Object.hasOwn(snapshot.values, "hostLayout")
                    ? { hostLayout: normalizePluginModuleExpansion(snapshot.values["hostLayout"]) }
                    : {}),
                  ...(Object.hasOwn(snapshot.values, "sidebar")
                    ? { sidebar: normalizeSidebarRailWidths(snapshot.values["sidebar"]) }
                    : {}),
                }
              : snapshot.values,
          ) as ControlObject)
        : (merge(
            schema,
            undefined,
            section === "instructions"
              ? EMPTY_INSTRUCTIONS
              : section === "skills"
                ? EMPTY_SKILLS
                : section === "context"
                  ? DEFAULT_CONTEXT_SETTINGS
                  : section === "authReferences" || section === "pluginConfiguration"
                    ? {}
                    : section === "appearance"
                      ? {
                          ...input.builtin.sections.appearance,
                          ...(Object.hasOwn(input.builtin.sections.appearance, "hostLayout")
                            ? {
                                hostLayout: normalizePluginModuleExpansion(
                                  input.builtin.sections.appearance["hostLayout"],
                                ),
                              }
                            : {}),
                          ...(Object.hasOwn(input.builtin.sections.appearance, "sidebar")
                            ? {
                                sidebar: normalizeSidebarRailWidths(
                                  input.builtin.sections.appearance["sidebar"],
                                ),
                              }
                            : {}),
                        }
                      : input.builtin.sections[section],
            "",
            provenance,
            {
              kind: "builtin",
              profileId: null,
              revision: input.builtin.revision,
              state: "value",
            },
          ) as ControlObject);
      if (snapshot) Object.assign(provenance, structuredClone(snapshot.provenance));
      let orphaned: Set<string> | undefined;
      const apply = (
        patch: PatchObject | undefined,
        kind: FieldProvenance["kind"],
        revision: string,
        owner: string | null,
      ) => {
        if (patch)
          values = merge(
            schema,
            values,
            section === "appearance"
              ? {
                  ...patch,
                  ...(Object.hasOwn(patch, "sidebar")
                    ? { sidebar: normalizeSidebarRailWidths(patch["sidebar"]) }
                    : {}),
                  ...(Object.hasOwn(patch, "hostLayout")
                    ? { hostLayout: normalizePluginModuleExpansion(patch["hostLayout"]) }
                    : {}),
                }
              : patch,
            "",
            provenance,
            {
              kind,
              profileId: owner,
              revision,
              state: "value",
            },
            orphaned,
          ) as ControlObject;
      };
      if (
        !snapshot &&
        section !== "instructions" &&
        section !== "skills" &&
        section !== "context" &&
        section !== "authReferences" &&
        section !== "pluginConfiguration"
      )
        apply(
          input.configured?.sections[section],
          "configured",
          input.configured?.revision ?? "",
          null,
        );
      if (entry.status === "deleted")
        warnings.push({ profileId, section, reason: "deleted-source" });
      else {
        if (source?.kind === "follow") {
          const warningCount = warnings.length;
          const inherited = resolveSection(source.profileId, source.section);
          if (warnings.length > warningCount) orphaned = new Set();
          validate(schema, inherited.values, "", input.bindings, false);
          values = merge(schema, values, inherited.values, "", provenance, {
            kind: "builtin",
            profileId: null,
            revision: input.builtin.revision,
            state: "value",
          }) as ControlObject;
          for (const [path, inheritedSource] of Object.entries(inherited.provenance)) {
            if (inheritedSource.state === "removed") removeValue(values, path);
            clearProvenance(provenance, path);
            provenance[path] = structuredClone(inheritedSource);
          }
        }
        apply(saved?.local, "saved", profile?.revision ?? "", profileId);
        apply(currentDraft?.local, "draft", draft?.revision ?? "", profileId);
      }
      if (input.unavailableBindings === "omit" && schema.kind === "object")
        for (const [key, field] of Object.entries(schema.fields)) {
          const value = values[key];
          const path = pointer("", key);
          if (
            "binding" in field &&
            field.binding &&
            typeof value === "string" &&
            !input.bindings[field.binding].has(value) &&
            // Only the edit being resolved now stays strict; copied snapshots keep old draft
            // provenance and must remain repairable.
            !(
              draft &&
              profileId === input.profileId &&
              provenance[path]?.kind === "draft" &&
              provenance[path]?.revision === draft.revision
            )
          ) {
            Reflect.deleteProperty(values, key);
            clearProvenance(provenance, path);
          }
        }
      validate(schema, values, "", input.bindings, false);
      if (section === "context") contextSettings(values);
      return freeze({ values, provenance });
    } finally {
      active.delete(edge);
    }
  };
  const sections = Object.fromEntries(
    PROFILE_SECTIONS.map((section) => [section, resolveSection(input.profileId, section)]),
  ) as Record<ProfileSection, ResolvedSection>;
  for (const section of PROFILE_SECTIONS)
    validate(
      section === "instructions"
        ? INSTRUCTIONS_SCHEMA
        : section === "skills"
          ? SKILLS_SCHEMA
          : section === "context"
            ? CONTEXT_SCHEMA
            : input.schemas[section],
      sections[section].values,
      "",
      input.bindings,
    );
  return freeze({ profileId: input.profileId, sections, warnings });
}

export function resolveProfile(input: ResolutionInput): ResolvedProfile {
  if (!input.draft) return resolveCandidate(input);
  // A rejected draft never replaces or mutates the last usable saved configuration.
  const saved = resolveCandidate(input);
  try {
    return resolveCandidate(input, input.draft);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return freeze({ ...saved, draftError: error.message });
  }
}

export function snapshotSection(section: ResolvedSection): ResolvedSection {
  return freeze(structuredClone(section));
}

/** Removes only the editable definition; admitted snapshots and authority live elsewhere. */
export function deleteProfileDefinition(
  profiles: ReadonlyMap<string, ProfileEntry>,
  profileId: string,
): ReadonlyMap<string, ProfileEntry> {
  if (!profiles.has(profileId)) throw new TypeError(`profile ${profileId} is missing`);
  const next = new Map(profiles);
  next.set(profileId, { status: "deleted" });
  return next;
}
