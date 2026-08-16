/**
 * sypi-editor — a boxed prompt input.
 *
 * Subclasses SyPi's `CustomEditor` via `ctx.ui.setEditorComponent`. Both are
 * feature-detected at `session_start` (a named import of a missing export
 * resolves to `undefined` under jiti, silently); absent either, notify once
 * and no-op.
 */
import * as PiHost from "@synthryn/sypi-coding-agent/extension-api";
import { isStaleContextError } from "@synthryn/sypi-coding-agent/extension-api";
import { makeBoxedEditorClass, PROMPT, resolvePalette } from "./editor.js";
import { createDoublePasteHandler } from "./double-paste.js";
export const DIAGNOSTIC =
  "sypi-editor: this host build lacks setEditorComponent/CustomEditor — boxed input disabled.";
/** The host's editor class, feature-detected at `session_start`. */
function extractTheme(value) {
  if (
    value !== null &&
    typeof value === "object" &&
    typeof value.fg === "function" &&
    typeof value.getBgAnsi === "function"
  ) {
    return value;
  }
  return undefined;
}
export function installBoxedEditor(ui, Base) {
  const setEditor = ui.setEditorComponent;
  if (typeof setEditor !== "function" || typeof Base !== "function") {
    ui.notify?.(DIAGNOSTIC, "warning");
    return false;
  }
  const theme = extractTheme(ui.theme);
  const EditorClass = makeBoxedEditorClass(Base);
  const factory = (tui, editorTheme, keybindings) =>
    new EditorClass(tui, editorTheme, keybindings, {
      palette: resolvePalette(theme, editorTheme.borderColor),
      prompt: PROMPT,
    });
  setEditor(factory);
  return true;
}
export function installDoublePaste(ui) {
  const onTerminalInput = ui.onTerminalInput;
  const getEditorText = ui.getEditorText;
  const setEditorText = ui.setEditorText;
  if (
    typeof onTerminalInput !== "function" ||
    typeof getEditorText !== "function" ||
    typeof setEditorText !== "function"
  ) {
    return undefined;
  }
  const handleDoublePaste = createDoublePasteHandler(
    { getEditorText, setEditorText },
    { warn: (message) => ui.notify?.(message, "warning") },
  );
  return onTerminalInput(handleDoublePaste);
}
/** Only an interactive TUI owns the shared editor surface; a headless/subagent context must stay untouched. */
function isInteractive(ctx) {
  try {
    return ctx.hasUI && ctx.mode === "tui";
  } catch (error) {
    // A stale ctx throws on any property read; treat that as not interactive.
    if (isStaleContextError(error)) return false;
    throw error;
  }
}
export default function (api) {
  let unsubscribeDoublePaste;
  api.on("session_start", (_event, ctx) => {
    unsubscribeDoublePaste?.();
    unsubscribeDoublePaste = undefined;
    if (!isInteractive(ctx)) return;
    const Base = PiHost.CustomEditor;
    installBoxedEditor(ctx.ui, Base);
    unsubscribeDoublePaste = installDoublePaste(ctx.ui);
  });
  api.on("session_shutdown", () => {
    unsubscribeDoublePaste?.();
    unsubscribeDoublePaste = undefined;
  });
}
