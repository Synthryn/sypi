import { basename } from "node:path";
import { stringify } from "smol-toml";
import { parseToml } from "../../config/toml.ts";
import type { Effective, Provenance } from "../../config/settings.ts";
import type { SettingDefinition } from "../../config/registry.ts";
import { tokensText } from "../models/model.ts";

/** Layers the page writes: the files that hold what a user chooses. */
export type Target = "global" | "project";
const TARGETS: readonly Target[] = ["global", "project"];

/** A staged change; nothing reaches a file until Save. */
export type Pending =
  | { readonly kind: "set"; readonly value: unknown; readonly scope: Target }
  | { readonly kind: "reset"; readonly scope: Target };

export const slug = (tab: string): string =>
  tab
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");

/** Tabs belonging to visual/appearance customisation, shown first in the Appearance category. */
export const APPEARANCE_TABS = [
  "Appearance",
  "Theme",
  "Chat",
  "Composer",
  "Header",
  "Layout",
  "Tool cards",
  "Status line",
  "Interface",
  "Accessibility",
] as const;

/** Renaming what the app says is the rarest visit, so its page comes last under Text & labels. */
export const TEXT_LABEL_TABS = ["Labels"] as const;

/** A sidebar category heading and the ordered tabs shown under it. */
export interface SidebarGroup {
  readonly category: string;
  readonly tabs: readonly string[];
}

/**
 * Appearance tabs first, Behaviour (plus any unrecognised catch-all tabs) second, Labels last,
 * and dynamic plugin sections at the end. Every tab in the registry is preserved.
 */
export const tabsOf = (definitions: readonly SettingDefinition[]): string[] => {
  const all = [...new Set(definitions.map((d) => d.ui.tab))];
  const appearance = APPEARANCE_TABS.filter((tab) => all.includes(tab));
  const textLabels = TEXT_LABEL_TABS.filter((tab) => all.includes(tab));
  const placed = new Set<string>([...appearance, ...textLabels]);
  const behaviour = all.filter((tab) => !placed.has(tab) && !tab.startsWith("plugin:"));
  const plugins = all.filter((tab) => tab.startsWith("plugin:"));
  return [...appearance, ...behaviour, ...textLabels, ...plugins];
};

/**
 * Groups every settings tab under Appearance, Behaviour, Text & labels, and optional Plugin
 * settings headings. Any tab not matched by an explicit category falls into Behaviour so zero
 * tabs can ever become invisible or unreachable.
 */
export function categorizeTabs(
  tabs: readonly string[],
  pluginTabs: readonly string[] = [],
): SidebarGroup[] {
  const appearanceSet = new Set<string>(APPEARANCE_TABS);
  const textSet = new Set<string>(TEXT_LABEL_TABS);
  const appearance: string[] = [];
  const behaviour: string[] = [];
  const textLabels: string[] = [];
  const plugins: string[] = [...pluginTabs];

  for (const tab of tabs) {
    if (tab.startsWith("plugin:")) plugins.push(tab);
    else if (appearanceSet.has(tab)) appearance.push(tab);
    else if (textSet.has(tab)) textLabels.push(tab);
    else behaviour.push(tab);
  }

  const groups: SidebarGroup[] = [];
  if (appearance.length > 0) groups.push({ category: "Appearance", tabs: appearance });
  if (behaviour.length > 0) groups.push({ category: "Behaviour", tabs: behaviour });
  if (textLabels.length > 0) groups.push({ category: "Text & labels", tabs: textLabels });
  if (plugins.length > 0) groups.push({ category: "Plugin settings", tabs: plugins });
  return groups;
}

/** Every word of the query must appear in the setting's tab, group, label, id or description. */
export function matches(definition: SettingDefinition, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const haystack =
    `${definition.ui.tab} ${definition.ui.group} ${definition.ui.label} ${definition.id} ${definition.description}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** Count of matching settings per tab for a non-empty search query. */
export function hitCounts(
  definitions: readonly SettingDefinition[],
  query: string,
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (query.trim() === "") return counts;
  for (const definition of definitions) {
    if (matches(definition, query)) {
      counts[definition.ui.tab] = (counts[definition.ui.tab] ?? 0) + 1;
    }
  }
  return counts;
}

/** What decides whether a setting applies here. */
export interface Facts {
  readonly platform: string;
  readonly graphics: boolean;
  readonly get: (id: string) => unknown;
}

/** Whether the setting makes sense on this machine and with the other settings as they are. */
export function applies(definition: SettingDefinition, facts: Facts): boolean {
  const need = definition.applies;
  return (
    need === undefined ||
    ((need.platform === undefined || need.platform.includes(facts.platform)) &&
      (need.graphics !== true || facts.graphics) &&
      (need.setting === undefined || facts.get(need.setting.id) === need.setting.value))
  );
}

/** Settings listed now: a search spans every tab (and finds rows that do not apply), otherwise the active tab's rows that apply. */
export const visibleSettings = (
  definitions: readonly SettingDefinition[],
  query: string,
  tab: string,
  facts?: Facts,
): SettingDefinition[] =>
  query.trim() === ""
    ? definitions.filter((d) => d.ui.tab === tab && (facts === undefined || applies(d, facts)))
    : definitions.filter((d) => matches(d, query));

export const targetsOf = (definition: SettingDefinition): Target[] =>
  TARGETS.filter((target) => definition.scopes.includes(target));

/** Where a change to the setting goes unless the user chose: the file layer that holds it now. */
export function defaultTarget(
  definition: SettingDefinition,
  source: Provenance,
): Target | undefined {
  const allowed = targetsOf(definition);
  const holder = allowed.find((target) => target === source.layer);
  return holder ?? allowed[0];
}

/** A model role's value as its model's name (`unbound` when none); `undefined` for any other value. */
export function bindingName(value: unknown, unbound: string): string | undefined {
  if (typeof value !== "object" || value === null || !("credential" in value)) return undefined;
  const { credential, model, label } = value as {
    credential: string;
    model: string;
    label: string;
  };
  return credential === "" ? unbound : label === "" ? model : label;
}

/** A token count in short form only when that form is exact (32k, 1M); otherwise the number itself. */
function exactTokens(tokens: number): string {
  const short = tokensText(tokens);
  const scale = short.endsWith("M") ? 1_000_000 : short.endsWith("k") ? 1_000 : 1;
  return Number.parseFloat(short) * scale === tokens ? short : String(tokens);
}

/** A table of numbers, words or lists (windows or tiers per model, chains per role) as `name value` pairs; undefined for any other. */
function tableSummary(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length === 0) return "none";
  const parts: string[] = [];
  for (const [name, item] of entries) {
    if (typeof item === "number") parts.push(`${name} ${exactTokens(item)}`);
    else if (typeof item === "string") parts.push(`${name} ${item}`);
    else if (Array.isArray(item) && item.every((step) => typeof step === "object"))
      parts.push(`${name} ${item.length}`);
    else return undefined;
  }
  return parts.join(", ");
}

export function show(value: unknown): string {
  if (typeof value === "string") return value === "" ? '""' : value;
  const table = tableSummary(value);
  if (table !== undefined) return table;
  return JSON.stringify(value) ?? String(value);
}

/** A value as the user reads it: an enum option by its label, anything else as `show` gives. */
export function shownText(definition: SettingDefinition, value: unknown): string {
  if (definition.type !== "enum" || typeof value !== "string" || value === "") return show(value);
  const label = definition.labels?.[value];
  if (label !== undefined) return label;
  return /^[A-Z0-9]+$/u.test(value)
    ? value
    : (value[0]?.toUpperCase() ?? "") + value.slice(1).replaceAll("-", " ");
}

/** The text an editor starts with: a value as TOML for structured settings. */
export function editTextOf(definition: SettingDefinition, value: unknown): string {
  if (definition.type === "object") return stringify({ value }).trim();
  return typeof value === "string" ? value : String(value);
}

/** The value a text stands for, or what is wrong with it. */
export function parseText(
  definition: SettingDefinition,
  text: string,
): { readonly value: unknown } | { readonly error: string } {
  if (definition.type === "object") {
    const parsed = parseToml(text);
    if (!parsed.ok) return { error: `line ${parsed.line}: ${parsed.message}` };
    if (!("value" in parsed.table)) return { error: "write it as value = ..." };
    return definition.parse(parsed.table["value"]);
  }
  if (definition.type === "integer") {
    return /^-?\d+$/u.test(text.trim())
      ? definition.parse(Number(text.trim()))
      : { error: "must be a whole number" };
  }
  return definition.parse(text);
}

/** The next value a toggle, cycle or stepper gives (`undefined` when the type has no such step). */
export function stepValue(
  definition: SettingDefinition,
  current: unknown,
  direction: 1 | -1,
): unknown {
  if (definition.type === "boolean") return !current;
  if (definition.type === "enum" && definition.options !== undefined) {
    const { options } = definition;
    const at = options.indexOf(current as string);
    return options[(at + direction + options.length) % options.length];
  }
  if (definition.type === "integer" && typeof current === "number") {
    const next = current + direction;
    return Math.min(definition.max ?? next, Math.max(definition.min ?? next, next));
  }
  return undefined;
}

/**
 * The value to show for a setting: a staged value, or what the layers give. A staged reset shows
 * what the layers below the target would give.
 */
export function shownValue(effective: Effective<unknown>, pending: Pending | undefined): unknown {
  if (pending?.kind === "set") return pending.value;
  if (pending?.kind === "reset") {
    const below = [
      { source: effective.source, value: effective.value },
      ...effective.shadowed,
    ].find((layer) => layer.source.layer !== pending.scope);
    return below?.value;
  }
  return effective.value;
}

/** A file from a folder above the workspace shows its whole path: its name alone says nothing about which folder it is. */
export function describeSource(source: Provenance, parents: readonly string[] = []): string {
  if (source.file === undefined) return source.layer;
  const name = parents.includes(source.file) ? source.file : basename(source.file);
  return `${source.layer} ${name}${source.line === undefined ? "" : `:${source.line}`}`;
}
