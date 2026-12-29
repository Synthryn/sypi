import { isRecord } from "../config/files.ts";

// Apart from the catalog: reading the settings must not load SyTUI (a headless start).

interface CommandOverride {
  readonly title?: string;
  /** Replaces the canonical slash name; the old names stay as aliases. */
  readonly rename?: string;
  readonly aliases?: readonly string[];
  readonly hidden?: boolean;
  readonly priority?: number;
}

/** User rebinding of one action, from `keymap.<id>` in the config; `[]` unbinds. */
export interface KeymapOverride {
  readonly keys: readonly string[];
  readonly priority?: number;
  /** A key preset's entry (loses to the user's own); absent means the user's. */
  readonly source?: "preset";
}

export interface ActionOverrides {
  readonly keymap: Readonly<Record<string, KeymapOverride>>;
  readonly commands: Readonly<Record<string, CommandOverride>>;
}

export const NO_OVERRIDES: ActionOverrides = { keymap: {}, commands: {} };

const strings = (v: unknown): readonly string[] | undefined =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0)
    ? (v as string[])
    : undefined;

export function parseOverrides(input: { keymap?: unknown; commands?: unknown }): {
  overrides: ActionOverrides;
  problems: string[];
} {
  const problems: string[] = [];
  const keymap: Record<string, KeymapOverride> = {};
  const commands: Record<string, CommandOverride> = {};
  const section = (
    name: "keymap" | "commands",
    value: unknown,
    apply: (id: string, entry: Record<string, unknown>) => void,
  ) => {
    if (value === undefined) return;
    if (!isRecord(value)) return void problems.push(`${name} must be an object`);
    for (const [id, entry] of Object.entries(value)) {
      if (!isRecord(entry)) problems.push(`${name}.${id} must be an object`);
      else apply(id, entry);
    }
  };
  const priority = (path: string, v: unknown): number | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === "number" && Number.isFinite(v)) return v;
    problems.push(`${path}.priority must be a number`);
    return undefined;
  };
  section("keymap", input.keymap, (id, entry) => {
    const keys = strings(entry["keys"]);
    if (keys === undefined)
      return void problems.push(`keymap.${id}.keys must be a list of key names`);
    const p = priority(`keymap.${id}`, entry["priority"]);
    keymap[id] = p === undefined ? { keys } : { keys, priority: p };
  });
  section("commands", input.commands, (id, entry) => {
    const out: { -readonly [K in keyof CommandOverride]: CommandOverride[K] } = {};
    const { title, rename, aliases, hidden } = entry;
    if (typeof title === "string" && title.length > 0) out.title = title;
    else if (title !== undefined) problems.push(`commands.${id}.title must be a non-empty string`);
    if (typeof rename === "string" && rename.length > 0) out.rename = rename;
    else if (rename !== undefined)
      problems.push(`commands.${id}.rename must be a non-empty string`);
    const list = strings(aliases);
    if (list !== undefined) out.aliases = list;
    else if (aliases !== undefined) problems.push(`commands.${id}.aliases must be a list of names`);
    if (typeof hidden === "boolean") out.hidden = hidden;
    else if (hidden !== undefined) problems.push(`commands.${id}.hidden must be true or false`);
    const p = priority(`commands.${id}`, entry["priority"]);
    if (p !== undefined) out.priority = p;
    commands[id] = out;
  });
  // `/stats` moved from the `stats` package into `usage-insights`: what was bound for the old page follows it.
  for (const bound of [keymap, commands] as Record<string, unknown>[]) {
    const old = bound["page.stats.stats"];
    if (old !== undefined) bound["page.usage-insights.stats"] ??= old;
  }
  return { overrides: { keymap, commands }, problems };
}
