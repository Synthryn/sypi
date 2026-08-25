/**
 * The profile `discovery` block, normalized to fail-closed defaults that
 * mirror core's `getDiscoverySettings()`: enabled, allowUntrusted off, every
 * source and every kind enabled. Malformed values are dropped per field,
 * never thrown, so a typo'd block degrades to the defaults instead of
 * disabling discovery silently. The block is read through
 * `ctx.readScopedSettings("discovery")` and written through
 * `ctx.updateScopedSettings("discovery", ...)`; keep the two surfaces in
 * sync (the toggles below merge into the raw block, preserving sibling keys).
 */

export type DiscoveryKind = "skills" | "mcp" | "commands" | "tools";

export interface DiscoverySourceSetting {
  project?: boolean;
  user?: boolean;
}

export interface DiscoverySettings {
  enabled: boolean;
  allowUntrusted: boolean;
  /** Missing source entries read as enabled (both scopes). */
  sources: Record<string, DiscoverySourceSetting>;
  /** Missing kind entries read as enabled. */
  kinds: Partial<Record<DiscoveryKind, boolean>>;
}

export type SourceScopeValue = "both" | "project" | "user" | "off";

export const DISCOVERY_KIND_NAMES: readonly DiscoveryKind[] = [
  "skills",
  "mcp",
  "commands",
  "tools",
];

/** Capability kind → settings/status vocabulary (scanned kinds are singular). */
const KIND_PLURAL: Readonly<Record<string, DiscoveryKind>> = {
  skill: "skills",
  mcp: "mcp",
  command: "commands",
  tool: "tools",
};

/** Normalize a scanned capability kind to the settings/status kind vocabulary. */
export function kindPlural(kind: string): string {
  return KIND_PLURAL[kind] ?? kind;
}

/** Harness source rows in scan order; mcp-json has no user scope (root-only). */
export const DISCOVERY_SOURCE_IDS: readonly string[] = [
  "claude",
  "codex",
  "gemini",
  "opencode",
  "cursor",
  "windsurf",
  "cline",
  "github",
  "vscode",
  "mcp-json",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep only well-formed source entries; anything else stays at the default (enabled). */
function sanitizeSources(raw: unknown): Record<string, DiscoverySourceSetting> {
  if (!isRecord(raw)) return {};
  const out: Record<string, DiscoverySourceSetting> = {};
  for (const [source, scopes] of Object.entries(raw)) {
    if (!isRecord(scopes)) continue;
    const entry: DiscoverySourceSetting = {};
    if (typeof scopes["project"] === "boolean") entry.project = scopes["project"];
    if (typeof scopes["user"] === "boolean") entry.user = scopes["user"];
    out[source] = entry;
  }
  return out;
}

/** Keep only boolean kind toggles for known kind names; everything else stays enabled. */
function sanitizeKinds(raw: unknown): Partial<Record<DiscoveryKind, boolean>> {
  if (!isRecord(raw)) return {};
  const known = new Set<string>(DISCOVERY_KIND_NAMES);
  const out: Partial<Record<DiscoveryKind, boolean>> = {};
  for (const [kind, enabled] of Object.entries(raw)) {
    if (known.has(kind) && typeof enabled === "boolean") {
      out[kind as DiscoveryKind] = enabled;
    }
  }
  return out;
}

export function normalizeDiscoverySettings(raw: unknown): DiscoverySettings {
  const block = isRecord(raw) ? raw : {};
  return {
    enabled: typeof block["enabled"] === "boolean" ? block["enabled"] : true,
    allowUntrusted: typeof block["allowUntrusted"] === "boolean" ? block["allowUntrusted"] : false,
    sources: sanitizeSources(block["sources"]),
    kinds: sanitizeKinds(block["kinds"]),
  };
}

/** A kind toggle filters only the four wired kinds; hooks/extensions are always detected. */
export function itemKindEnabled(kind: string, kinds: DiscoverySettings["kinds"]): boolean {
  const name = kindPlural(kind);
  if (!DISCOVERY_KIND_NAMES.includes(name as DiscoveryKind)) return true;
  return kinds[name as DiscoveryKind] !== false;
}

/** A source entry filters per scope; a missing entry keeps the item. */
export function itemSourceEnabled(
  source: string,
  scope: string,
  sources: DiscoverySettings["sources"],
): boolean {
  const entry = sources[source];
  if (entry === undefined) return true;
  if (scope === "project") return entry.project !== false;
  if (scope === "user") return entry.user !== false;
  return true;
}

/** The four-way scope value a source row shows; missing entry reads "both" (default enabled). */
export function sourceValueOf(setting: DiscoverySourceSetting | undefined): SourceScopeValue {
  if (setting === undefined) return "both";
  const project = setting.project !== false;
  const user = setting.user !== false;
  if (project && user) return "both";
  if (project) return "project";
  if (user) return "user";
  return "off";
}

/** Scope choices per source row; mcp-json never has a user scope. */
export function sourceScopeOptions(source: string): readonly SourceScopeValue[] {
  return source === "mcp-json" ? ["project", "off"] : ["both", "project", "user", "off"];
}

/** The sources.<id> booleans a scope choice writes. */
export function sourceSettingOf(source: string, value: SourceScopeValue): DiscoverySourceSetting {
  if (source === "mcp-json") return { project: value === "project" };
  return {
    project: value === "both" || value === "project",
    user: value === "both" || value === "user",
  };
}

// ── block updaters (merge into the raw profile block, preserving siblings) ──

type DiscoveryBlock = Readonly<Record<string, unknown>> | undefined;

export function updateEnabled(current: DiscoveryBlock, enabled: boolean): Record<string, unknown> {
  return { ...current, enabled };
}

export function updateAllowUntrusted(
  current: DiscoveryBlock,
  allowUntrusted: boolean,
): Record<string, unknown> {
  return { ...current, allowUntrusted };
}

export function updateKind(
  current: DiscoveryBlock,
  kind: DiscoveryKind,
  enabled: boolean,
): Record<string, unknown> {
  const kinds = isRecord(current?.["kinds"]) ? { ...current["kinds"] } : {};
  kinds[kind] = enabled;
  return { ...current, kinds };
}

export function updateSource(
  current: DiscoveryBlock,
  source: string,
  value: SourceScopeValue,
): Record<string, unknown> {
  const sources = isRecord(current?.["sources"]) ? { ...current["sources"] } : {};
  sources[source] = sourceSettingOf(source, value);
  return { ...current, sources };
}
