import { getKeybindings, type Keybinding } from "./keybindings.ts";
import { visibleWidth } from "./utils.ts";

export type SettingsListHintAction = "activate" | "cancel";

interface HintAction {
  readonly bindings: readonly Keybinding[];
  readonly extras: readonly string[];
  readonly label: string;
}

/** Resolve active selection bindings into compact, width-safe footer lines. */
export function settingsListHintLines(width: number, includeSearch: boolean): readonly string[] {
  const actions: HintAction[] = [
    {
      bindings: ["tui.select.up", "tui.select.down"],
      extras: ["wheel"],
      label: "move",
    },
    {
      bindings: ["tui.select.pageUp", "tui.select.pageDown"],
      extras: [],
      label: "page",
    },
    ...(includeSearch ? [{ bindings: [], extras: [], label: "type search" }] : []),
    selectionActionHint("activate", "change", true),
    selectionActionHint("cancel", "cancel", false),
  ];
  return hintLines(width, actions);
}

/** Resolve the binding that retries a failed action without advertising another action. */
export function settingsRetryHintLines(
  width: number,
  action: SettingsListHintAction,
): readonly string[] {
  const label = action === "activate" ? "retry change" : "retry cancel";
  return hintLines(width, [selectionActionHint(action, label, false)]);
}

function selectionActionHint(
  action: SettingsListHintAction,
  label: string,
  includePointer: boolean,
): HintAction {
  return action === "activate"
    ? {
        bindings: ["tui.select.confirm"],
        extras: includePointer ? ["space", "click"] : ["space"],
        label,
      }
    : { bindings: ["tui.select.cancel"], extras: [], label };
}

function hintLines(width: number, actions: readonly HintAction[]): readonly string[] {
  const columns = Math.max(1, Math.floor(width));
  const texts = actions.map((action) => actionText(action, columns));
  const joined = `  ${texts.join("  ")}`;
  if (visibleWidth(joined) <= columns) return [joined];
  return actions.flatMap((action) => actionLines(action, columns));
}

function actionLines(action: HintAction, width: number): readonly string[] {
  const text = actionText(action, width);
  const inline = `  ${text}`;
  if (visibleWidth(inline) <= width) return [inline];

  const keys = actionKeys(action, width);
  const keyLine = `  ${keys}`;
  if (visibleWidth(keyLine) <= width) return [keyLine, `  ${action.label}`];

  return [`  ${compactKey(keys)}`, `  ${action.label}`];
}

function actionText(action: HintAction, width: number): string {
  const keys = actionKeys(action, width);
  return keys.length === 0 ? action.label : `${keys} ${action.label}`;
}

function actionKeys(action: HintAction, width: number): string {
  const bindings = action.bindings.flatMap((binding) => getKeybindings().getKeys(binding));
  const keys = unique([...bindings.map(compactKey), ...action.extras]);
  const full = keys.join("/");
  if (visibleWidth(`  ${full}`) <= width) return full;
  return compressedKey(keys[0] ?? "key");
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function compactKey(key: string): string {
  return key
    .replaceAll("pageDown", "pgdn")
    .replaceAll("pageUp", "pgup")
    .replaceAll("escape", "esc")
    .replaceAll("backspace", "bksp")
    .replaceAll("delete", "del")
    .replaceAll("insert", "ins");
}

function compressedKey(key: string): string {
  return compactKey(key)
    .replaceAll("ctrl", "c")
    .replaceAll("shift", "s")
    .replaceAll("alt", "a")
    .replaceAll("super", "m");
}
