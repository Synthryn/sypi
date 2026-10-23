import { isPluginHostId } from "../../../protocol/src/plugin-host-contract.ts";
import type { ResolvedProfile } from "./resolve.ts";

export interface ProfilePluginPackage {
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
