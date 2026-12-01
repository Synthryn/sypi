import { isPluginHostId, isPluginHostJson } from "../../../protocol/src/plugin-host-guards.ts";
import { type PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import type { ResolvedProfile } from "./resolve.ts";

interface ProfilePluginPackage {
  readonly origin: string;
  readonly packageId: string;
  readonly enabled: boolean;
}
export function isProfilePluginPackages(value: unknown): value is readonly ProfilePluginPackage[] {
  if (!Array.isArray(value) || value.length > 128) return false;
  const identities = new Set<string>();
  return value.every((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    if (
      Object.keys(item).length !== 3 ||
      !isPluginHostId(item["origin"]) ||
      !isPluginHostId(item["packageId"]) ||
      typeof item["enabled"] !== "boolean"
    )
      return false;
    const key = JSON.stringify([item["origin"], item["packageId"]]);
    if (identities.has(key)) return false;
    identities.add(key);
    return true;
  });
}
export function profilePluginPackages(profile: ResolvedProfile): readonly ProfilePluginPackage[] {
  const value = profile.sections.pluginConfiguration.values["hostPackages"];
  if (value === undefined) return [];
  if (!isProfilePluginPackages(value)) throw new TypeError("invalid host-owned plugin packages");
  return value;
}

export interface ProfilePluginSettings {
  readonly origin: string;
  readonly packageId: string;
  readonly value: PluginHostJson;
}
export function isProfilePluginSettings(value: unknown): value is readonly ProfilePluginSettings[] {
  if (!Array.isArray(value) || value.length > 128) return false;
  const identities = new Set<string>();
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    if (
      Object.keys(item).length !== 3 ||
      !isPluginHostId(item["origin"]) ||
      !isPluginHostId(item["packageId"]) ||
      !isPluginHostJson(item["value"]) ||
      Buffer.byteLength(JSON.stringify(item["value"]), "utf8") > 8192
    )
      return false;
    const key = JSON.stringify([item["origin"], item["packageId"]]);
    if (identities.has(key)) return false;
    identities.add(key);
  }
  return Buffer.byteLength(JSON.stringify(value), "utf8") <= 65536;
}
export function profilePluginSettings(profile: ResolvedProfile): readonly ProfilePluginSettings[] {
  const value = profile.sections.pluginConfiguration.values["hostSettings"] ?? [];
  if (!isProfilePluginSettings(value)) throw new TypeError("invalid host-owned plugin settings");
  return value;
}

function settingsRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read only the authenticated package's namespace from an admission, never live settings. */
export function admittedPackageConfiguration(
  admitted: PluginHostJson,
  profileId: string,
  origin: string,
  packageId: string,
): PluginHostJson {
  // Admissions carry the whole snapshot ({ profile, revisions }); older callers pass the profile.
  const profile =
    settingsRecord(admitted) && settingsRecord(admitted["profile"])
      ? admitted["profile"]
      : admitted;
  if (!settingsRecord(profile)) return null;
  const sections = profile["sections"];
  if (!settingsRecord(sections)) return null;
  const section = sections["pluginConfiguration"];
  if (!settingsRecord(section)) return null;
  const values = section["values"];
  if (!settingsRecord(values)) return null;
  const settings = values["hostSettings"] ?? [];
  if (profile["profileId"] !== profileId || !isProfilePluginSettings(settings))
    throw new TypeError("invalid admitted plugin settings");
  const selected = settings.find(
    (entry) => entry.origin === origin && entry.packageId === packageId,
  );
  return structuredClone(selected?.value ?? null);
}
