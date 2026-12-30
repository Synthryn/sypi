import { parseKeySequence } from "@synthryn/sytui";
import { actionIconOf } from "./action-icons.ts";
import { COMMAND_ALIASES } from "./aliases.ts";
import { formatChord } from "./chord-text.ts";
import { NO_OVERRIDES, type ActionOverrides } from "./overrides.ts";
import type { ActionMeta, ActionOwner } from "./registry.ts";

type KeySource = "default" | "preset" | "user";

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
  /**
   * Chords the person set that cannot work, one line each: lost to another action, or a sequence
   * whose start is a chord of its own. A preset taking a default is not one.
   */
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

/** Key names SyTUI reads beside single characters and F1 to F35; published builds accept any name. */
const KEY_NAMES: ReadonlySet<string> = new Set(
  "backspace begin caps-lock contextmenu delete down end enter escape home insert left menu num-lock pagedown pageup pause plus print-screen right scroll-lock space tab up kp-begin media-fast-forward media-next media-pause media-play media-play-pause media-previous media-record media-reverse media-rewind media-stop mute volume-down volume-up".split(
    " ",
  ),
);
const isKeyName = (key: string): boolean =>
  [...key].length === 1 || KEY_NAMES.has(key) || /^f(?:[1-9]|[12]\d|3[0-5])$/u.test(key);

/**
 * A normalized chord spelled with SyTUI's key names (`esc` is `escape`), or `undefined` when a
 * key or modifier does not exist.
 */
function canonicalChord(chord: string): string | undefined {
  const parsed = parseKeySequence(chord);
  if (!parsed.ok || !parsed.value.every(({ key }) => isKeyName(key))) return undefined;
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
  /** The person chose it: in `actions.keymap`, `commands` or a key setting. */
  readonly mine: boolean;
  /** The setting the keys come from, to name in a notice. */
  readonly setting: string | undefined;
}

const described = ({ action, setting }: Claim): string =>
  `"${action.title}" (${action.id})${setting === undefined ? "" : ` in ${setting}`}`;

/** Chords of this scope share the app-wide keymap, where one chord may hide another's sequence. */
const global = (action: ResolvedAction): boolean =>
  action.keyScope === undefined || action.keyScope === "session";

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
    const setting =
      keySource === "user"
        ? `actions.keymap."${spec.id}".keys`
        : keySource === "default"
          ? spec.keySetting
          : undefined;
    const mine = keySource === "user" || (keySource === "default" && spec.keyChosen === true);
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
        mine,
        setting,
      },
      keys: (keymap?.keys ?? spec.keys ?? []).flatMap((raw) => {
        if (raw.trim() === "") return [];
        const chord = canonicalChord(normalizeChord(raw));
        if (chord !== undefined) return [chord];
        diagnostics.push(
          `key setting of "${spec.title}" (${spec.id})${setting === undefined ? "" : ` in ${setting}`}: cannot read "${raw}", so it is not bound; use a key name such as a, enter or f5, after ctrl, alt, shift, super or cmd`,
        );
        return [];
      }),
      slash: [...new Set(slash)],
      slashUser: command?.rename !== undefined || command?.aliases !== undefined,
    };
  });

  const settle = (kind: "key" | "slash name", claims: Map<string, Claim[]>): Map<string, Claim> => {
    const won = new Map<string, Claim>();
    for (const [name, list] of claims) {
      const ranked = list.toSorted(compare);
      const [winner] = ranked;
      if (winner === undefined) continue;
      won.set(name, winner);
      if (kind === "key") {
        const losers = ranked.slice(1);
        for (const loser of losers) (loser.action.lostKeys as string[]).push(name);
        const byHand =
          losers.some((c) => c.mine) || ranked.every((c) => c.rank === RANK.default && !c.mine);
        if (byHand && losers.length > 0) {
          clashes.push(
            `key ${formatChord(name)} is set for ${ranked.map(described).join(" and ")}: only "${winner.action.title}" gets it, so change one of them`,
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
        list.push({ ...d.claim, rank: RANK[d.claim.action.keySource] });
      }
      keyClaims.set(key, list);
    }
    for (const name of d.slash) {
      const list = slashClaims.get(name) ?? [];
      list.push({ ...d.claim, rank: d.slashUser ? RANK.user : RANK.default });
      slashClaims.set(name, list);
    }
  }
  const keyOwner = settle("key", keyClaims);
  const slashOwner = settle("slash name", slashClaims);
  // A chord that is bound by itself runs at once, so a sequence starting with it never does.
  for (const [chord, claim] of keyOwner) {
    if (!global(claim.action) || !chord.includes(" ")) continue;
    const strokes = chord.split(" ");
    for (let end = 1; end < strokes.length; end += 1) {
      const start = strokes.slice(0, end).join(" ");
      const first = keyOwner.get(start);
      if (first === undefined || !global(first.action)) continue;
      keyOwner.delete(chord);
      (claim.action.lostKeys as string[]).push(chord);
      clashes.push(
        `key ${formatChord(chord)} of ${described(claim)} never runs: ${formatChord(start)} alone is ${described(first)}, so change one of them`,
      );
      diagnostics.push(
        `key ${chord} of ${claim.action.id} is hidden by ${start} of ${first.action.id}`,
      );
      break;
    }
  }
  for (const d of drafts) {
    const action = d.claim.action;
    action.keys.push(
      ...d.keys.filter((k, i) => d.keys.indexOf(k) === i && keyOwner.get(k)?.action === action),
    );
    action.slash.push(...d.slash.filter((n) => slashOwner.get(n)?.action === action));
  }

  const actions = drafts.map((d) => d.claim.action as ResolvedAction);
  return {
    actions,
    diagnostics,
    clashes,
    byKey: (chord) => keyOwner.get(normalizeChord(chord))?.action,
    bySlash: (name) => slashOwner.get(normalizeSlash(name))?.action,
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
