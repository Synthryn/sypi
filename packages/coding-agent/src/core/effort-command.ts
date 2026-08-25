/**
 * Builtin `/effort` — the thinking-level command. Registers through the
 * builtin command manifest and runs only when no extension owns the `effort`
 * command (the frozen sypi-effort package registers it when installed),
 * mirroring the builtin /review dispatch: the interactive editor chain falls
 * through to the extension's handler when one is registered.
 *
 * The command persists an explicit choice through the session's
 * EffortPreferences (profile-scoped state); the legacy flat effort.json map is
 * the migration source, never a write target. Stored/declared levels are
 * re-applied on profile change and re-clamped on model switch by the session.
 */
import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import {
  type AutocompleteItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";

import { isThinkingLevel, THINKING_LEVELS } from "./effort.ts";
import { legend } from "./tui/legend.ts";
import {
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  type Binding,
} from "./tui/list-surface-event.ts";
import { modalComponent } from "./tui/modal.ts";
import { modalOverlayOptions, type OverlayHost } from "./tui/overlay.ts";
import { Picker, type PickerItem, type PickerSelection } from "./tui/picker.ts";

export const LEVEL_DESCRIPTIONS: Record<ThinkingLevel, string> = {
  off: "no extended thinking (fastest)",
  minimal: "minimal reasoning",
  low: "light reasoning",
  medium: "balanced reasoning",
  high: "deep reasoning",
  xhigh: "very deep reasoning",
  max: "maximum reasoning (slowest)",
};

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 10,
  maxPrimaryColumnWidth: 24,
  regionIdPrefix: "select-item",
};
const PICKER_BINDINGS: readonly Binding[] = [
  { ...CURSOR_BINDING, action: "move" },
  { ...COMMIT_BINDING, action: "pick" },
  { ...DISMISS_BINDING, pointerHint: "", action: "close" },
];

/** A model's thinking capabilities — the subset of `Model` the picker needs. */
export interface EffortModelCapabilities {
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
}

/**
 * The levels the current model actually supports: everything for an unknown
 * model, only `off` for a non-reasoning model, and for a reasoning model,
 * all levels minus any the model's `thinkingLevelMap` marks unsupported (null).
 */
export function supportedLevels(model: EffortModelCapabilities | undefined): ThinkingLevel[] {
  if (model === undefined) return [...THINKING_LEVELS];
  if (model.reasoning === false) return ["off"];
  const map = model.thinkingLevelMap;
  if (map === undefined) return [...THINKING_LEVELS];
  return THINKING_LEVELS.filter((level) => level === "off" || map[level] !== null);
}

export interface EffortMenu {
  items: PickerItem<ThinkingLevel>[];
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
  const items: PickerItem<ThinkingLevel>[] = supported.map((level) => ({
    value: level,
    label: level === defaultLevel ? `${level} (default)` : level,
    description: LEVEL_DESCRIPTIONS[level],
  }));
  return { items, activeIndex: supported.indexOf(current), current, default: defaultLevel };
}

/** `listTheme` is injected so tests can drive the picker without an initialized theme. */
export function createEffortPicker(
  items: readonly PickerItem<ThinkingLevel>[],
  activeIndex: number,
  listTheme: SelectListTheme,
  done: (value: ThinkingLevel | undefined) => void,
): Picker<ThinkingLevel> {
  const options = {
    items,
    maxVisibleRows: PICKER_MAX_VISIBLE,
    theme: listTheme,
    layout: PICKER_LAYOUT,
    legend: false,
    onSelect: (selection: PickerSelection<ThinkingLevel>): void => done(selection.value),
    onCancel: (): void => done(undefined),
  } as const;
  return activeIndex >= 0
    ? new Picker({ ...options, selectedIndex: activeIndex })
    : new Picker(options);
}

/** Slash-argument completions for `/effort`, filtered by the typed prefix. */
export function effortArgumentCompletions(prefix: string): AutocompleteItem[] | null {
  const levels = THINKING_LEVELS.filter((level) => level.startsWith(prefix));
  if (levels.length === 0) return null;
  return levels.map((level) => ({
    value: level,
    label: level,
    description: LEVEL_DESCRIPTIONS[level],
  }));
}

export interface BuiltinEffortHost {
  readonly hasUI: boolean;
  /** Board mount target; interactive mode supplies its overlay host. */
  readonly overlay: OverlayHost;
  readonly notify: (message: string, level: "info" | "warning" | "error") => void;
  /** Current session thinking level (already clamped by the session). */
  readonly getCurrentLevel: () => ThinkingLevel;
  /** Effective default level for the active profile (stored choice or declared). */
  readonly getDefaultLevel: () => ThinkingLevel | undefined;
  readonly getModel: () => EffortModelCapabilities | undefined;
  /** Active profile name for the "saved to profile" confirmation. */
  readonly getProfileName: () => string;
  /** Apply + persist an explicit choice (the session clamps to the model). */
  readonly setPreferredLevel: (level: ThinkingLevel) => void;
  /** SelectList theme factory; injected so tests run without an initialized theme. */
  readonly getListTheme: () => SelectListTheme;
}

/** Run the builtin effort command. Returns false when an extension owns `/effort`. */
export async function runBuiltinEffort(host: BuiltinEffortHost, raw: string): Promise<boolean> {
  const arg = raw.trim();
  if (arg !== "") {
    if (!isThinkingLevel(arg)) {
      host.notify(`effort: invalid level "${arg}" — valid: ${THINKING_LEVELS.join(", ")}`, "error");
      return true;
    }
    host.setPreferredLevel(arg);
    host.notify(`effort: ${arg} (saved to profile ${host.getProfileName()})`, "info");
    return true;
  }

  if (!host.hasUI) {
    host.notify("effort: needs an interactive UI to pick — use /effort <level>", "warning");
    return true;
  }

  const menu = buildEffortMenu(
    host.getCurrentLevel(),
    host.getDefaultLevel(),
    supportedLevels(host.getModel()),
  );
  const chosen = await host.overlay.custom<ThinkingLevel | undefined>(
    (_tui, theme, _keybindings, done) =>
      modalComponent(createEffortPicker(menu.items, menu.activeIndex, host.getListTheme(), done), {
        title: "effort",
        theme,
        size: "small",
        legend: legend({
          bindings: PICKER_BINDINGS,
          style: (text): string => theme.fg("dim", text),
        }),
      }),
    {
      overlay: true,
      overlayOptions: (): ReturnType<typeof modalOverlayOptions> =>
        modalOverlayOptions("small", {
          columns: process.stdout.columns,
          rows: process.stdout.rows,
        }),
    },
  );
  if (chosen !== undefined && isThinkingLevel(chosen)) {
    host.setPreferredLevel(chosen);
    host.notify(`effort: ${chosen} (saved to profile ${host.getProfileName()})`, "info");
  }
  return true;
}
