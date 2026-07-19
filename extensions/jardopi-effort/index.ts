/**
 * jardopi-effort — the thinking-level (“effort”) domain (T-069).
 *
 * `/effort` (no args) opens a picker anchored like native `/model` (T-089:
 * `ctx.ui.custom({overlay:false})` renders in place of the editor, same as
 * Pi's builtin selectors — not a centered floating pane): every thinking
 * level the current model supports, the CURRENT level
 * preselected and the profile DEFAULT marked `(default)`; Esc cancels.
 * `/effort <level>` is a fast-path direct set (with argument completions).
 * The chosen level applies via Pi's `setThinkingLevel` and is persisted per
 * active profile to `~/.pi/agent/jardopi/effort.json` (L3 — never a repo), then
 * re-applied on session start, after model switches (Pi re-clamps to the new
 * model), and on profile change. This is the successor to the `/effort` that
 * lived in jardopi-models; on first run it migrates any per-profile `effort`
 * found in the legacy `models.json` (one-time, best-effort). L2: no tool, one
 * command.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  AutocompleteItem,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  activeProfile,
  boardWithSeparator,
  jardopiHome,
  onProfileChange,
  readJsonState,
  readProfile,
  readState,
  updateJsonState,
  writeJsonState,
  writeState,
} from "../../core/index.ts";

/** Pi's thinking level union, derived from the extension API (no re-export exists). */
export type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

/** Pi's valid thinking levels (mirrors `VALID_THINKING_LEVELS` in dist/cli/args.js). */
export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly ThinkingLevel[];

/** One-line description per level, shown as the picker's secondary column. */
export const LEVEL_DESCRIPTIONS: Record<ThinkingLevel, string> = {
  off: "No extended thinking (fastest)",
  minimal: "Minimal reasoning",
  low: "Light reasoning",
  medium: "Balanced reasoning",
  high: "Deep reasoning",
  xhigh: "Very deep reasoning",
  max: "Maximum reasoning (slowest)",
};

export function isThinkingLevel(value: string): value is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value);
}

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 10,
  maxPrimaryColumnWidth: 24,
};

/** Path of the effort preference file (global jardopi state, L3). */
export function effortStatePath(): string {
  return join(jardopiHome(), "effort.json");
}

/** Path of the legacy jardopi-models preference file (migration source only). */
function modelsStatePath(): string {
  return join(jardopiHome(), "models.json");
}

/** A non-array object; per-entry level validation happens in `toEffortMap`. */
const EFFORT_FILE_SCHEMA = Type.Record(Type.String(), Type.Unknown());

/** Keep only the valid per-profile thinking levels from a raw effort.json object. */
function toEffortMap(raw: Record<string, unknown>): Record<string, ThinkingLevel> {
  const out: Record<string, ThinkingLevel> = {};
  for (const [profile, level] of Object.entries(raw)) {
    if (typeof level === "string" && isThinkingLevel(level)) out[profile] = level;
  }
  return out;
}

/** Whole effort file keyed by profile name ({} when missing/corrupt). */
function readEffortFile(): Record<string, ThinkingLevel> {
  return toEffortMap(readJsonState(effortStatePath(), EFFORT_FILE_SCHEMA, {}));
}

/** Persist the whole effort map atomically (creates the jardopi home if needed). */
function writeEffortFile(map: Record<string, ThinkingLevel>): void {
  writeJsonState(effortStatePath(), map);
}

/** Read one profile's saved level (undefined when unset). */
export function readStoredEffort(profile: string): ThinkingLevel | undefined {
  return readEffortFile()[profile];
}

/** Update one profile's saved level read-modify-write under a lock; other profiles untouched. */
export function updateEffort(profile: string, level: ThinkingLevel): void {
  updateJsonState(effortStatePath(), EFFORT_FILE_SCHEMA, {}, (raw) => {
    const map = toEffortMap(raw);
    map[profile] = level;
    return map;
  });
}

/**
 * A profile's effective default level (T-085): a live /effort choice saved in
 * effort.json wins; else the profile JSON's declared `effort` field.
 */
export function effortFor(profile: string): ThinkingLevel | undefined {
  const stored = readStoredEffort(profile);
  if (stored !== undefined) return stored;
  const declared = readProfile(profile)?.effort;
  return declared !== undefined && isThinkingLevel(declared) ? declared : undefined;
}

/** state.json cache flag marking the one-time models.json → effort.json migration done. */
const MODELS_MIGRATION_FLAG = "effortMigratedFromModels";

/**
 * One-time, best-effort migration: copy any per-profile `effort` from the
 * legacy `models.json` into `effort.json`. Guarded by a state.json cache flag so
 * it runs at most once (idempotent) and never clobbers an already-saved level.
 */
export function migrateFromModelsJson(): void {
  const state = readState();
  const cache: Record<string, unknown> = { ...state.cache };
  if (cache[MODELS_MIGRATION_FLAG] === true) return;

  const efforts = readEffortFile();
  let changed = false;
  let modelsRaw: unknown;
  try {
    modelsRaw = JSON.parse(readFileSync(modelsStatePath(), "utf8"));
  } catch {
    // no legacy models.json (or unreadable) → nothing to copy
    modelsRaw = undefined;
  }
  if (typeof modelsRaw === "object" && modelsRaw !== null && !Array.isArray(modelsRaw)) {
    for (const [profile, prefs] of Object.entries(modelsRaw as Record<string, unknown>)) {
      if (efforts[profile] !== undefined) continue;
      if (typeof prefs !== "object" || prefs === null) continue;
      const effort = (prefs as Record<string, unknown>)["effort"];
      if (typeof effort === "string" && isThinkingLevel(effort)) {
        efforts[profile] = effort;
        changed = true;
      }
    }
  }
  if (changed) writeEffortFile(efforts);
  cache[MODELS_MIGRATION_FLAG] = true;
  writeState({ cache });
}

/** A model's thinking capabilities — the subset of Pi's `Model` we read to clamp the picker. */
interface ModelCapabilities {
  reasoning?: boolean;
  thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
}

/**
 * The levels the current model actually supports: everything for an unknown
 * model, only `off` for a non-reasoning model, and — for a reasoning model —
 * all levels minus any the model's `thinkingLevelMap` marks unsupported (null).
 */
export function supportedLevels(model: ModelCapabilities | undefined): ThinkingLevel[] {
  if (model === undefined) return [...THINKING_LEVELS];
  if (model.reasoning === false) return ["off"];
  const map = model.thinkingLevelMap;
  if (map === undefined) return [...THINKING_LEVELS];
  return THINKING_LEVELS.filter((level) => level === "off" || map[level] !== null);
}

export interface EffortMenu {
  items: SelectItem[];
  /** Index of the current level in `items`, or -1 when it is not shown. */
  activeIndex: number;
  current: ThinkingLevel;
  /** The profile's saved level, or undefined when unset. */
  default: ThinkingLevel | undefined;
}

/**
 * Build the picker rows: value = level, label marks the profile default with
 * `(default)`; description is the level's one-liner. `activeIndex` points at the
 * current level so the overlay preselects it.
 */
export function buildEffortMenu(
  current: ThinkingLevel,
  defaultLevel: ThinkingLevel | undefined,
  supported: readonly ThinkingLevel[],
): EffortMenu {
  const items: SelectItem[] = supported.map((level) => ({
    value: level,
    label: level === defaultLevel ? `${level} (default)` : level,
    description: LEVEL_DESCRIPTIONS[level],
  }));
  return { items, activeIndex: supported.indexOf(current), current, default: defaultLevel };
}

/**
 * Wire a `SelectList` overlay component: the current row preselected, `onSelect`
 * resolves with the chosen level, `onCancel` (Esc) resolves undefined.
 * `listTheme` is injected so tests can drive it without an initialized theme.
 */
export function createEffortPicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  done: (value: string | undefined) => void,
): SelectList {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/** Apply a level (Pi re-clamps to the model), persist it per profile, and notify. */
function applyEffort(
  pi: ExtensionAPI,
  profile: string,
  level: ThinkingLevel,
  ctx: ExtensionCommandContext,
): void {
  pi.setThinkingLevel(level);
  updateEffort(profile, level);
  ctx.ui.notify(`effort: ${level} (saved to profile ${profile})`, "info");
}

/** Read the active profile's effective level and apply it (no-op when unset). */
function applyStoredEffort(pi: ExtensionAPI, cwd: string | undefined): void {
  const level = effortFor(activeProfile(cwd));
  if (level !== undefined) pi.setThinkingLevel(level);
}

export default function (pi: ExtensionAPI): void {
  // One-time carry-over from the retired jardopi-models /effort.
  migrateFromModelsJson();

  // The cwd last seen from a real context — lets the profile-change listener
  // honor a project-pinned profile, where switching the global one is a no-op.
  let lastCwd: string | undefined;

  // Restore the profile's effort on session start, re-apply after model switches
  // (Pi clamps to the new model's capabilities), and follow /profile.
  pi.on("session_start", (_event, ctx) => {
    lastCwd = ctx.cwd;
    applyStoredEffort(pi, ctx.cwd);
  });
  pi.on("model_select", (_event, ctx) => {
    lastCwd = ctx.cwd;
    applyStoredEffort(pi, ctx.cwd);
  });
  onProfileChange(() => {
    applyStoredEffort(pi, lastCwd);
  });

  pi.registerCommand("effort", {
    description: "Set the thinking level: /effort opens a picker, /effort <level> is a fast-path",
    getArgumentCompletions: (prefix): AutocompleteItem[] | null => {
      const levels = THINKING_LEVELS.filter((level) => level.startsWith(prefix));
      if (levels.length === 0) return null;
      return levels.map((level) => ({
        value: level,
        label: level,
        description: LEVEL_DESCRIPTIONS[level],
      }));
    },
    handler: async (args, ctx): Promise<void> => {
      lastCwd = ctx.cwd;
      const profile = activeProfile(ctx.cwd);
      const arg = args.trim();

      if (arg !== "") {
        if (!isThinkingLevel(arg)) {
          ctx.ui.notify(
            `effort: invalid level "${arg}" — valid: ${THINKING_LEVELS.join(", ")}`,
            "error",
          );
          return;
        }
        applyEffort(pi, profile, arg, ctx);
        return;
      }

      if (!ctx.hasUI) {
        ctx.ui.notify("effort: needs an interactive UI to pick — use /effort <level>", "warning");
        return;
      }

      const menu = buildEffortMenu(
        pi.getThinkingLevel(),
        effortFor(profile),
        supportedLevels(ctx.model),
      );
      // T-089: `overlay:false` renders in place of the editor — the same
      // `showSelector` path native `/model` uses — instead of a centered
      // floating pane. See docs/extensions-map.md "Picker UI convention".
      const chosen = await ctx.ui.custom<string | undefined>(
        (_tui, _theme, _keybindings, done) =>
          boardWithSeparator(
            createEffortPicker(menu.items, menu.activeIndex, getSelectListTheme(), done),
          ),
        { overlay: false },
      );
      if (chosen !== undefined && chosen !== "" && isThinkingLevel(chosen)) {
        applyEffort(pi, profile, chosen, ctx);
      }
    },
  });
}
