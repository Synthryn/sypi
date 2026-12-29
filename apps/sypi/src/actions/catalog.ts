import { parseKeySequence } from "@synthryn/sytui";
import { isRecord } from "../config/files.ts";
import { actionIconOf } from "./action-icons.ts";
import { COMMAND_ALIASES } from "./aliases.ts";
import type { ActionMeta, ActionOwner } from "./registry.ts";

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

type KeySource = "default" | "preset" | "user";

export interface ActionOverrides {
  readonly keymap: Readonly<Record<string, KeymapOverride>>;
  readonly commands: Readonly<Record<string, CommandOverride>>;
}

export const NO_OVERRIDES: ActionOverrides = { keymap: {}, commands: {} };

export interface ResolvedAction {
  readonly id: string;
  readonly title: string;
  /** The user gave it a title (`commands.<id>.title`), which menus show instead of their own wording. */
  readonly retitled: boolean;
  readonly icon: string | undefined;
  readonly owner: ActionOwner;
  readonly keys: readonly string[];
  readonly keySource: KeySource;
  /** Chords this action asked for and lost to another action (see `diagnostics`). */
  readonly lostKeys: readonly string[];
  /** Canonical first. Names that lost a conflict are not here. */
  readonly slash: readonly string[];
  readonly hidden: boolean;
  readonly priority: number;
  readonly palette: boolean;
  readonly keyScope: string | undefined;
  readonly argumentHint: string | undefined;
}

interface Completion {
  readonly name: string;
  readonly title: string;
  readonly id: string;
}

export interface ActionCatalog {
  readonly actions: readonly ResolvedAction[];
  readonly diagnostics: readonly string[];
  /** Chords two actions were set to by hand: the person is told both. A preset taking a default is not one. */
  readonly clashes: readonly string[];
  byKey(chord: string): ResolvedAction | undefined;
  bySlash(name: string): ResolvedAction | undefined;
  /** Canonical names only, hidden actions absent, ordered by priority then name. */
  complete(prefix: string): readonly Completion[];
  /** Palette entries: not hidden, palette not switched off. */
  palette(): readonly ResolvedAction[];
}

const MODIFIERS = ["ctrl", "alt", "shift", "super"];

function normalizeStroke(stroke: string): string {
  const parts = stroke.split("+");
  const key = parts.pop() ?? "";
  const mods = parts.map((m) => (m === "cmd" ? "super" : m));
  const known = MODIFIERS.filter((m) => mods.includes(m));
  return [...known, ...mods.filter((m) => !MODIFIERS.includes(m)), key].join("+");
}

/** `Ctrl+Shift+P` and `shift+ctrl+p` are one chord; spaces separate the strokes of a sequence. */
export const normalizeChord = (chord: string): string =>
  chord.trim().toLowerCase().split(/\s+/u).map(normalizeStroke).join(" ");

/**
 * A normalized chord spelled with SyTUI's key names (`esc` is `escape`), or `undefined` when a
 * key or modifier does not exist.
 */
function canonicalChord(chord: string): string | undefined {
  const parsed = parseKeySequence(chord);
  if (!parsed.ok) return undefined;
  const strokes = parsed.value.map(({ key, modifiers }) => {
    const mods = (modifiers ?? []).map((m) => (m === "control" ? "ctrl" : m));
    // `+` separates the parts of a chord, so the key itself keeps its name.
    return normalizeStroke([...mods, key === "+" ? "plus" : key].join("+"));
  });
  // A terminal cannot send Meta apart from Alt, and no action asks for it.
  return strokes.some((stroke) => stroke.includes("meta+")) ? undefined : strokes.join(" ");
}

const visible = (a: ResolvedAction): boolean => !a.hidden;

const normalizeSlash = (name: string): string => name.trim().replace(/^\//u, "").toLowerCase();

interface Claim {
  readonly action: ResolvedAction;
  /** 2 for the user's own choice, 1 for a preset's, 0 for a default. */
  readonly rank: number;
}

const RANK: Readonly<Record<KeySource, number>> = { default: 0, preset: 1, user: 2 };

function compare(a: Claim, b: Claim): number {
  return (
    b.action.priority - a.action.priority ||
    b.rank - a.rank ||
    Number(a.action.owner !== "core") - Number(b.action.owner !== "core") ||
    (a.action.id < b.action.id ? -1 : a.action.id > b.action.id ? 1 : 0)
  );
}

export function buildCatalog(
  specs: readonly ActionMeta[],
  overrides: ActionOverrides = NO_OVERRIDES,
): ActionCatalog {
  const declared = new Set(specs.flatMap((spec) => (spec.slash ?? []).map(normalizeSlash)));
  const diagnostics: string[] = [];
  const clashes: string[] = [];
  const drafts = specs.map((spec) => {
    const command = overrides.commands[spec.id];
    const keymap = overrides.keymap[spec.id];
    const slash = [...(spec.slash ?? [])].map(normalizeSlash);
    for (const alias of COMMAND_ALIASES[slash[0] ?? ""] ?? [])
      if (!declared.has(alias)) slash.push(alias);
    if (command?.rename !== undefined) {
      slash.unshift(normalizeSlash(command.rename));
    }
    for (const alias of command?.aliases ?? []) slash.push(normalizeSlash(alias));
    const keySource: KeySource =
      keymap === undefined ? "default" : keymap.source === "preset" ? "preset" : "user";
    return {
      claim: {
        action: {
          id: spec.id,
          title: command?.title ?? spec.title,
          retitled: command?.title !== undefined,
          icon: actionIconOf(spec.id, spec.icon),
          owner: spec.owner ?? "core",
          keys: [] as string[],
          keySource,
          lostKeys: [] as string[],
          slash: [] as string[],
          hidden: command?.hidden ?? spec.hidden ?? false,
          priority: keymap?.priority ?? command?.priority ?? 0,
          palette: spec.palette ?? true,
          keyScope: spec.keyScope,
          argumentHint: spec.argumentHint,
        },
      },
      keys: (keymap?.keys ?? spec.keys ?? []).flatMap((raw) => {
        if (raw.trim() === "") return [];
        const chord = canonicalChord(normalizeChord(raw));
        if (chord !== undefined) return [chord];
        diagnostics.push(
          `key setting of "${spec.title}" (${spec.id}): cannot read "${raw}", so it is not bound; use a key name such as a, enter or f5, after ctrl, alt, shift, super or cmd`,
        );
        return [];
      }),
      slash: [...new Set(slash)],
      slashUser: command?.rename !== undefined || command?.aliases !== undefined,
    };
  });

  const settle = (
    kind: "key" | "slash name",
    claims: Map<string, Claim[]>,
  ): Map<string, ResolvedAction> => {
    const won = new Map<string, ResolvedAction>();
    for (const [name, list] of claims) {
      const ranked = list.toSorted(compare);
      const [winner] = ranked;
      if (winner === undefined) continue;
      won.set(name, winner.action);
      if (kind === "key") {
        for (const loser of ranked.slice(1)) (loser.action.lostKeys as string[]).push(name);
        const byHand =
          ranked.some((c) => c.rank === RANK.user) || ranked.every((c) => c.rank === RANK.default);
        if (byHand && ranked.length > 1) {
          const named = ranked.map((c) => `"${c.action.title}" (${c.action.id})`).join(" and ");
          clashes.push(
            `key ${name} is set for ${named}: only "${winner.action.title}" gets it, so change one of them`,
          );
        }
      }
      if (ranked.length > 1) {
        const rest = ranked.slice(1).map((c) => c.action.id);
        diagnostics.push(
          `${kind} ${name} is claimed by ${ranked.map((c) => c.action.id).join(", ")}; ${winner.action.id} wins (priority ${winner.action.priority}), ${rest.join(", ")} lose it`,
        );
      }
    }
    return won;
  };

  const keyClaims = new Map<string, Claim[]>();
  const slashClaims = new Map<string, Claim[]>();
  for (const d of drafts) {
    for (const key of d.keys) {
      const list = keyClaims.get(key) ?? [];
      if (!list.some((c) => c.action.id === d.claim.action.id)) {
        list.push({ action: d.claim.action, rank: RANK[d.claim.action.keySource] });
      }
      keyClaims.set(key, list);
    }
    for (const name of d.slash) {
      const list = slashClaims.get(name) ?? [];
      list.push({ action: d.claim.action, rank: d.slashUser ? RANK.user : RANK.default });
      slashClaims.set(name, list);
    }
  }
  const keyOwner = settle("key", keyClaims);
  const slashOwner = settle("slash name", slashClaims);
  for (const d of drafts) {
    const action = d.claim.action;
    action.keys.push(
      ...d.keys.filter((k, i) => d.keys.indexOf(k) === i && keyOwner.get(k) === action),
    );
    action.slash.push(...d.slash.filter((n) => slashOwner.get(n) === action));
  }

  const actions = drafts.map((d) => d.claim.action as ResolvedAction);
  return {
    actions,
    diagnostics,
    clashes,
    byKey: (chord) => keyOwner.get(normalizeChord(chord)),
    bySlash: (name) => slashOwner.get(normalizeSlash(name)),
    complete(prefix) {
      const wanted = normalizeSlash(prefix);
      return actions
        .filter(visible)
        .flatMap((a) => {
          const name = a.slash[0];
          return name !== undefined && name.startsWith(wanted)
            ? [{ name, title: a.title, id: a.id, priority: a.priority }]
            : [];
        })
        .toSorted((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))
        .map(({ name, title, id }) => ({ name, title, id }));
    },
    palette: () => actions.filter((a) => visible(a) && a.palette),
  };
}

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
