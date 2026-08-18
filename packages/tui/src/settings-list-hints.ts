import { getKeybindings, type Keybinding } from "./keybindings.ts";
import { visibleWidth } from "./utils.ts";

export type SettingsListHintAction = "activate" | "cancel";

/** Routes currently admitted by a settings surface and safe to advertise. */
export interface SettingsListHintRoutes {
  readonly move: boolean;
  readonly page: boolean;
  readonly activate: boolean;
  readonly cancel: boolean;
  readonly pointerCancel?: boolean;
}

interface HintAction {
  readonly bindings: readonly Keybinding[];
  readonly extras: readonly string[];
  readonly label: string;
}

/** Resolve active selection bindings into compact, width-safe footer lines. */
export function settingsListHintLines(
  width: number,
  includeSearch: boolean,
  routes: SettingsListHintRoutes = {
    move: true,
    page: true,
    activate: true,
    cancel: true,
    pointerCancel: true,
  },
): readonly string[] {
  const actions: HintAction[] = [];
  if (routes.move) {
    actions.push({
      bindings: ["tui.select.up", "tui.select.down"],
      extras: ["wheel"],
      label: "move",
    });
  }
  if (routes.page) {
    actions.push({
      bindings: ["tui.select.pageUp", "tui.select.pageDown"],
      extras: [],
      label: "page",
    });
  }
  if (includeSearch && routes.move) {
    actions.push({ bindings: [], extras: [], label: "type search" });
  }
  if (routes.activate) actions.push(selectionActionHint("activate", "change", true));
  if (routes.cancel)
    actions.push(selectionActionHint("cancel", "cancel", routes.pointerCancel ?? false));
  return hintLines(width, actions);
}

/** Resolve the binding that retries a failed action without advertising another action. */
export function settingsRetryHintLines(
  width: number,
  action: SettingsListHintAction,
  includeCancel = false,
): readonly string[] {
  const label = action === "activate" ? "retry change" : "retry cancel";
  const actions = [selectionActionHint(action, label, true)];
  if (includeCancel && action !== "cancel") {
    actions.push(selectionActionHint("cancel", "cancel", true));
  }
  return hintLines(width, actions);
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
    : { bindings: ["tui.select.cancel"], extras: includePointer ? ["right-click"] : [], label };
}

function hintLines(width: number, actions: readonly HintAction[]): readonly string[] {
  const columns = Math.max(1, Math.floor(width));
  const texts = actions.map(actionText);
  const joined = `  ${texts.join("  ")}`;
  if (visibleWidth(joined) <= columns) return [joined];
  return actions.flatMap((action) => actionLines(action, columns));
}

function actionLines(action: HintAction, width: number): readonly string[] {
  const text = actionText(action);
  const inline = prefixed(text, width);
  if (visibleWidth(inline) <= width) return [inline];

  const keys = actionKeys(action);
  if (keys.length === 0) return wrapHintText(action.label, width);
  return [...wrapKeyAlternates(keys, width), ...wrapHintText(action.label, width)];
}

function actionText(action: HintAction): string {
  const keys = actionKeys(action);
  return keys.length === 0 ? action.label : `${keys.join("/")} ${action.label}`;
}

function actionKeys(action: HintAction): readonly string[] {
  const bindings = action.bindings.flatMap((binding) => getKeybindings().getKeys(binding));
  return unique([...bindings.map(compactKey), ...action.extras]);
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

function wrapKeyAlternates(keys: readonly string[], width: number): readonly string[] {
  const lines: string[] = [];
  let line = "";
  for (const key of keys) {
    const candidate = line.length === 0 ? key : `${line}/${key}`;
    if (visibleWidth(prefixed(candidate, width)) <= width) {
      line = candidate;
      continue;
    }
    if (line.length > 0) lines.push(prefixed(line, width));
    if (visibleWidth(prefixed(key, width)) <= width) {
      line = key;
      continue;
    }
    lines.push(...wrapHintText(key, width));
    line = "";
  }
  if (line.length > 0) lines.push(prefixed(line, width));
  return lines;
}

function wrapHintText(text: string, width: number): readonly string[] {
  const prefix = hintPrefix(width);
  const contentWidth = Math.max(1, width - visibleWidth(prefix));
  const lines: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    lines.push(`${prefix}${rest.slice(0, contentWidth)}`);
    rest = rest.slice(contentWidth);
  }
  return lines.length === 0 ? [prefix] : lines;
}

function prefixed(text: string, width: number): string {
  return `${hintPrefix(width)}${text}`;
}

function hintPrefix(width: number): string {
  return width >= 3 ? "  " : "";
}
