/** sypi-effort — the thinking-level ("effort") domain: no tool, one command. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type {
  AutocompleteItem,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import {
  activeProfile,
  onProfileChange,
  readProfile,
  readState,
  resolveProfile,
  writeState,
} from "../../core/profile.ts";
import { sypiHome } from "../../core/paths.ts";
import { mountBoard } from "../../core/tui/board.ts";
import { readJsonState, updateJsonState, writeJsonState } from "../../core/state.ts";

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

/** Path of the effort preference file (global sypi state). */
export function effortStatePath(): string {
  return join(sypiHome(), "effort.json");
}

/** Path of the legacy sypi-models preference file (migration source only). */
function modelsStatePath(): string {
  return join(sypiHome(), "models.json");
}

/** A non-array object; per-entry level validation happens in `toEffortMap`. */
const EFFORT_FILE_SCHEMA = Type.Record(Type.String(), Type.Unknown());

function toEffortMap(raw: Record<string, unknown>): Record<string, ThinkingLevel> {
  const out: Record<string, ThinkingLevel> = {};
  for (const [profile, level] of Object.entries(raw)) {
    if (typeof level === "string" && isThinkingLevel(level)) out[profile] = level;
  }
  return out;
}

function readEffortFile(): Record<string, ThinkingLevel> {
  return toEffortMap(readJsonState(effortStatePath(), EFFORT_FILE_SCHEMA, {}));
}

/** Persist the whole effort map atomically (creates the sypi home if needed). */
function writeEffortFile(map: Record<string, ThinkingLevel>): void {
  writeJsonState(effortStatePath(), map);
}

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
 * A profile's effective default level: a live /effort choice saved in
 * effort.json wins; else the profile JSON's declared `effort` field.
 */
export function effortFor(
  profile: string,
  cwd?: string,
  projectTrusted = false,
): ThinkingLevel | undefined {
  const stored = readStoredEffort(profile);
  if (stored !== undefined) return stored;
  const declared =
    profile === activeProfile(cwd, projectTrusted)
      ? resolveProfile(cwd, projectTrusted)?.effort
      : readProfile(profile)?.effort;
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
 * model, only `off` for a non-reasoning model, and for a reasoning model,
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
  default: ThinkingLevel | undefined;
}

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

/** `listTheme` is injected so tests can drive the picker without an initialized theme. */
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

function applyStoredEffort(
  pi: ExtensionAPI,
  cwd: string | undefined,
  projectTrusted: boolean,
): void {
  const level = effortFor(activeProfile(cwd, projectTrusted), cwd, projectTrusted);
  if (level !== undefined) pi.setThinkingLevel(level);
}

export default function (pi: ExtensionAPI): void {
  // One-time carry-over from the retired sypi-models /effort.
  migrateFromModelsJson();

  // The cwd last seen from a real context, so the profile-change listener can
  // honor a project-pinned profile, where switching the global one is a no-op.
  let lastCwd: string | undefined;
  let lastProjectTrusted = false;

  // Restore the profile's effort on session start, re-apply after model switches
  // (Pi clamps to the new model's capabilities), and follow /profile.
  pi.on("session_start", (_event, ctx) => {
    lastCwd = ctx.cwd;
    lastProjectTrusted = ctx.isProjectTrusted();
    applyStoredEffort(pi, ctx.cwd, lastProjectTrusted);
  });
  pi.on("model_select", (_event, ctx) => {
    lastCwd = ctx.cwd;
    lastProjectTrusted = ctx.isProjectTrusted();
    applyStoredEffort(pi, ctx.cwd, lastProjectTrusted);
  });
  onProfileChange(() => {
    applyStoredEffort(pi, lastCwd, lastProjectTrusted);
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
      lastProjectTrusted = ctx.isProjectTrusted();
      const profile = activeProfile(ctx.cwd, lastProjectTrusted);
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
        effortFor(profile, ctx.cwd, lastProjectTrusted),
        supportedLevels(ctx.model),
      );
      const chosen = await mountBoard<string | undefined>(
        ctx,
        (done) => createEffortPicker(menu.items, menu.activeIndex, getSelectListTheme(), done),
        {
          height: "centered",
          title: "effort",
          legend: () => ["↑↓ move · enter pick · q/esc close"],
        },
      );
      if (chosen !== undefined && chosen !== "" && isThinkingLevel(chosen)) {
        applyEffort(pi, profile, chosen, ctx);
      }
    },
  });
}
