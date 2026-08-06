/**
 * sypi-editor — a boxed prompt input.
 *
 * Subclasses SyPi's `CustomEditor` via `ctx.ui.setEditorComponent`. Both are
 * feature-detected at `session_start` (a named import of a missing export
 * resolves to `undefined` under jiti, silently); absent either, notify once
 * and no-op.
 */
import * as PiHost from "@synthryn/sypi-coding-agent/extension-api";
import {
  isStaleContextError,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { EditorTheme, TUI } from "@synthryn/sypi-tui";
import {
  type BoxedEditorFactory,
  type CustomEditor,
  type CustomEditorCtor,
  makeBoxedEditorClass,
  PROMPT,
  resolvePalette,
} from "./editor.ts";

export const DIAGNOSTIC =
  "sypi-editor: this host build lacks setEditorComponent/CustomEditor — boxed input disabled.";

export interface EditorUi {
  setEditorComponent?: (factory: BoxedEditorFactory | undefined) => void;
  notify?: (message: string, level?: "info" | "warning" | "error") => void;
  theme?: unknown;
}

/** The host's editor class, feature-detected at `session_start`. */
function extractTheme(value: unknown): Theme | undefined {
  if (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { fg?: unknown }).fg === "function" &&
    typeof (value as { getBgAnsi?: unknown }).getBgAnsi === "function"
  ) {
    return value as Theme;
  }
  return undefined;
}

export function installBoxedEditor(ui: EditorUi, Base: unknown): boolean {
  const setEditor = ui.setEditorComponent;
  if (typeof setEditor !== "function" || typeof Base !== "function") {
    ui.notify?.(DIAGNOSTIC, "warning");
    return false;
  }
  const theme = extractTheme(ui.theme);
  const EditorClass = makeBoxedEditorClass(Base as CustomEditorCtor);
  const factory: BoxedEditorFactory = (
    tui: TUI,
    editorTheme: EditorTheme,
    keybindings,
  ): CustomEditor =>
    new EditorClass(tui, editorTheme, keybindings, {
      palette: resolvePalette(theme, editorTheme.borderColor),
      prompt: PROMPT,
    });
  setEditor(factory);
  return true;
}

/** Only an interactive TUI owns the shared editor surface; a headless/subagent context must stay untouched. */
function isInteractive(ctx: ExtensionContext): boolean {
  try {
    return ctx.hasUI === true && ctx.mode === "tui";
  } catch (error) {
    // A stale ctx throws on any property read; treat that as not interactive.
    if (isStaleContextError(error)) return false;
    throw error;
  }
}

export default function (api: ExtensionAPI): void {
  api.on("session_start", (_event, ctx: ExtensionContext) => {
    if (!isInteractive(ctx)) return;
    const Base = (PiHost as { CustomEditor?: unknown }).CustomEditor;
    installBoxedEditor(ctx.ui as unknown as EditorUi, Base);
  });
}
