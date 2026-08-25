import type { DiscoverySettings, Settings } from "./settings-types.ts";

const DISCOVERY_KIND_NAMES = ["skills", "mcp", "commands", "tools"] as const;
type DiscoveryKind = (typeof DISCOVERY_KIND_NAMES)[number];

/** Resolve the discovery switchboard without writing malformed values back. */
export function getDiscoverySettings(settings: Pick<Settings, "discovery">): DiscoverySettings {
  const discovery = settings.discovery;
  return {
    enabled: typeof discovery?.enabled === "boolean" ? discovery.enabled : true,
    allowUntrusted:
      typeof discovery?.allowUntrusted === "boolean" ? discovery.allowUntrusted : false,
    sources: sanitizeDiscoverySources(discovery?.sources),
    kinds: sanitizeDiscoveryKinds(discovery?.kinds),
  };
}

/** Keep only well-formed source entries; anything else stays at the default (enabled). */
function sanitizeDiscoverySources(
  sources: unknown,
): Record<string, { project?: boolean; user?: boolean }> {
  if (typeof sources !== "object" || sources === null || Array.isArray(sources)) return {};
  const out: Record<string, { project?: boolean; user?: boolean }> = {};
  for (const [source, scopes] of Object.entries(sources as Record<string, unknown>)) {
    if (typeof scopes !== "object" || scopes === null || Array.isArray(scopes)) continue;
    const record = scopes as Record<string, unknown>;
    const entry: { project?: boolean; user?: boolean } = {};
    if (typeof record["project"] === "boolean") entry.project = record["project"];
    if (typeof record["user"] === "boolean") entry.user = record["user"];
    out[source] = entry;
  }
  return out;
}

/** Keep only boolean kind toggles for known kind names; everything else stays enabled. */
function sanitizeDiscoveryKinds(kinds: unknown): Partial<Record<DiscoveryKind, boolean>> {
  if (typeof kinds !== "object" || kinds === null || Array.isArray(kinds)) return {};
  const known = new Set<string>(DISCOVERY_KIND_NAMES);
  const out: Partial<Record<DiscoveryKind, boolean>> = {};
  for (const [kind, enabled] of Object.entries(kinds as Record<string, unknown>)) {
    if (known.has(kind) && typeof enabled === "boolean") {
      out[kind as DiscoveryKind] = enabled;
    }
  }
  return out;
}
