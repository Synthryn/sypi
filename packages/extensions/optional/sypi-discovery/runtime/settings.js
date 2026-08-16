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
export const DISCOVERY_KIND_NAMES = ["skills", "mcp", "commands", "tools"];
/** Capability kind → settings/status vocabulary (scanned kinds are singular). */
const KIND_PLURAL = {
  skill: "skills",
  mcp: "mcp",
  command: "commands",
  tool: "tools",
};
/** Normalize a scanned capability kind to the settings/status kind vocabulary. */
export function kindPlural(kind) {
  return KIND_PLURAL[kind] ?? kind;
}
/** Harness source rows in scan order; mcp-json has no user scope (root-only). */
export const DISCOVERY_SOURCE_IDS = [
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
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Keep only well-formed source entries; anything else stays at the default (enabled). */
function sanitizeSources(raw) {
  if (!isRecord(raw)) return {};
  const out = {};
  for (const [source, scopes] of Object.entries(raw)) {
    if (!isRecord(scopes)) continue;
    const entry = {};
    if (typeof scopes["project"] === "boolean") entry.project = scopes["project"];
    if (typeof scopes["user"] === "boolean") entry.user = scopes["user"];
    out[source] = entry;
  }
  return out;
}
/** Keep only boolean kind toggles for known kind names; everything else stays enabled. */
function sanitizeKinds(raw) {
  if (!isRecord(raw)) return {};
  const known = new Set(DISCOVERY_KIND_NAMES);
  const out = {};
  for (const [kind, enabled] of Object.entries(raw)) {
    if (known.has(kind) && typeof enabled === "boolean") {
      out[kind] = enabled;
    }
  }
  return out;
}
export function normalizeDiscoverySettings(raw) {
  const block = isRecord(raw) ? raw : {};
  return {
    enabled: typeof block["enabled"] === "boolean" ? block["enabled"] : true,
    allowUntrusted: typeof block["allowUntrusted"] === "boolean" ? block["allowUntrusted"] : false,
    sources: sanitizeSources(block["sources"]),
    kinds: sanitizeKinds(block["kinds"]),
  };
}
/** A kind toggle filters only the four wired kinds; hooks/extensions are always detected. */
export function itemKindEnabled(kind, kinds) {
  const name = kindPlural(kind);
  if (!DISCOVERY_KIND_NAMES.includes(name)) return true;
  return kinds[name] !== false;
}
/** A source entry filters per scope; a missing entry keeps the item. */
export function itemSourceEnabled(source, scope, sources) {
  const entry = sources[source];
  if (entry === undefined) return true;
  if (scope === "project") return entry.project !== false;
  if (scope === "user") return entry.user !== false;
  return true;
}
/** The four-way scope value a source row shows; missing entry reads "both" (default enabled). */
export function sourceValueOf(setting) {
  if (setting === undefined) return "both";
  const project = setting.project !== false;
  const user = setting.user !== false;
  if (project && user) return "both";
  if (project) return "project";
  if (user) return "user";
  return "off";
}
/** Scope choices per source row; mcp-json never has a user scope. */
export function sourceScopeOptions(source) {
  return source === "mcp-json" ? ["project", "off"] : ["both", "project", "user", "off"];
}
/** The sources.<id> booleans a scope choice writes. */
export function sourceSettingOf(source, value) {
  if (source === "mcp-json") return { project: value === "project" };
  return {
    project: value === "both" || value === "project",
    user: value === "both" || value === "user",
  };
}
export function updateEnabled(current, enabled) {
  return { ...current, enabled };
}
export function updateAllowUntrusted(current, allowUntrusted) {
  return { ...current, allowUntrusted };
}
export function updateKind(current, kind, enabled) {
  const kinds = isRecord(current?.["kinds"]) ? { ...current["kinds"] } : {};
  kinds[kind] = enabled;
  return { ...current, kinds };
}
export function updateSource(current, source, value) {
  const sources = isRecord(current?.["sources"]) ? { ...current["sources"] } : {};
  sources[source] = sourceSettingOf(source, value);
  return { ...current, sources };
}
