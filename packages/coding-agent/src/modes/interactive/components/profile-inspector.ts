/**
 * Read-only presentation of one profile document for the profile workspace's
 * inspector pane: what a person weighing one profile against another needs —
 * which model runs, how much rope it gets, whether the session is remembered.
 * Machine-facing keys stay behind the raw JSON editor.
 */
import { visibleWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";

/** One human-facing line of the inspector: what it is called, what it says. */
export interface ProfileFacet {
  readonly label: string;
  readonly value: string;
}

/** Shown wherever a profile states nothing and the session's own setting stands. */
const SESSION_DEFAULT = "session default";

/**
 * Keys the facets above already speak for, plus the two keys that are not
 * settings at all. Everything else is counted into the raw-document hint.
 */
const SUMMARIZED_KEYS: ReadonlySet<string> = new Set([
  "$schema",
  "name",
  "description",
  "model",
  "effort",
  "permissions",
  "approval",
  "sandbox",
  "memory",
  "scope",
]);

/** Memory switches in the order a reader cares about them, and what each does. */
const MEMORY_BEHAVIORS: readonly (readonly [string, string])[] = [
  ["autoCapture", "captures as you go"],
  ["dream", "consolidates in the background"],
  ["reSearch", "re-searches after compaction"],
];
const MEMORY_AGGRESSIVENESS = new Set(["low", "default", "high", "max"]);

function stringField(body: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numberField(body: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = body[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function objectField(
  body: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> | undefined {
  const value = body[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>;
}

/** Sidebar row description: the profile's own words, else the model it pins. */
export function profileDescription(body: Readonly<Record<string, unknown>> | undefined): string {
  if (body === undefined) return "unreadable";
  const description = body["description"];
  if (typeof description === "string" && description !== "") return description;
  const model = body["model"];
  return typeof model === "string" && model !== "" ? model : "profile settings";
}

export function profilePurpose(body: Readonly<Record<string, unknown>>): string {
  return stringField(body, "description") ?? "no description yet";
}

function modelSummary(body: Readonly<Record<string, unknown>>): string {
  const model = stringField(body, "model") ?? SESSION_DEFAULT;
  const effort = stringField(body, "effort");
  return effort === undefined ? model : `${model} · ${effort} effort`;
}

/** Permission posture read across the three files that shape it, not one key. */
function permissionsSummary(body: Readonly<Record<string, unknown>>): string {
  const parts: string[] = [];
  const ruleset = stringField(body, "permissions");
  if (ruleset !== undefined) parts.push(`${ruleset} rules`);
  const posture = stringField(objectField(body, "approval") ?? {}, "posture");
  if (posture !== undefined) parts.push(`${posture} approvals`);
  const sandbox = stringField(objectField(body, "sandbox") ?? {}, "mode");
  if (sandbox !== undefined) parts.push(`${sandbox} sandbox`);
  return parts.length === 0 ? SESSION_DEFAULT : parts.join(" · ");
}

function memorySummary(body: Readonly<Record<string, unknown>>): string {
  const memory = objectField(body, "memory");
  if (memory === undefined) return SESSION_DEFAULT;
  const aggressiveness = stringField(memory, "aggressiveness");
  const level =
    aggressiveness !== undefined && MEMORY_AGGRESSIVENESS.has(aggressiveness)
      ? `${aggressiveness} aggressiveness`
      : undefined;
  const enabled = MEMORY_BEHAVIORS.filter(([key]) => memory[key] === true).map(
    ([, label]) => label,
  );
  if (enabled.length > 0)
    return [level, ...enabled].filter((part): part is string => part !== undefined).join(" · ");
  if (level !== undefined) return level;
  // Every switch off is a deliberate posture, not an absent one; say so rather
  // than falling through to the session default.
  return MEMORY_BEHAVIORS.some(([key]) => memory[key] === false)
    ? "off - nothing captured"
    : SESSION_DEFAULT;
}

function scopeSummary(body: Readonly<Record<string, unknown>>): string | undefined {
  const scope = objectField(body, "scope");
  if (scope === undefined) return undefined;
  const files = numberField(scope, "maxFiles");
  const lines = numberField(scope, "maxLines");
  const parts: string[] = [];
  if (files !== undefined) parts.push(`${files} ${files === 1 ? "file" : "files"}`);
  if (lines !== undefined) parts.push(`${lines} lines`);
  return parts.length === 0 ? undefined : `up to ${parts.join(", ")} per change`;
}

export function profileFacets(body: Readonly<Record<string, unknown>>): readonly ProfileFacet[] {
  const facets: ProfileFacet[] = [
    { label: "model", value: modelSummary(body) },
    { label: "permissions", value: permissionsSummary(body) },
    { label: "memory", value: memorySummary(body) },
  ];
  const scope = scopeSummary(body);
  if (scope !== undefined) facets.push({ label: "changes", value: scope });
  return facets;
}

/** Points at the one action that still shows the whole document verbatim. */
export function rawDocumentHint(body: Readonly<Record<string, unknown>>): string {
  const rest = Object.keys(body).filter((key) => !SUMMARIZED_KEYS.has(key)).length;
  const raw = "edit profile shows the raw JSON";
  return rest === 0 ? raw : `+${rest} more · ${raw}`;
}

export function profileFacetLines(facets: readonly ProfileFacet[], width: number): string[] {
  const keyWidth = Math.max(...facets.map((facet) => visibleWidth(facet.label)));
  const valueWidth = Math.max(10, width - keyWidth - 3);
  const lines: string[] = [];
  for (const facet of facets) {
    const label = `${facet.label}${" ".repeat(keyWidth - visibleWidth(facet.label))}`;
    const wrapped = wrapTextWithAnsi(facet.value, valueWidth);
    wrapped.forEach((segment, index) => {
      const prefix = index === 0 ? `${theme.fg("accent", label)}  ` : " ".repeat(keyWidth + 2);
      lines.push(`${prefix}${theme.fg("muted", segment)}`);
    });
  }
  return lines;
}

/** Pad to a visible-width column so ANSI colour never shifts the separator. */
export function padVisible(value: string, width: number): string {
  return `${value}${" ".repeat(Math.max(0, width - visibleWidth(value)))}`;
}
