/**
 * jardopi-editor — a boxed prompt input.
 *
 * Subclasses Pi's `CustomEditor` and registers it through
 * `ctx.ui.setEditorComponent`. Both APIs are recent, so both are feature-detected
 * at `session_start` — the class via a namespace probe of the host (a named
 * import of a missing export resolves to `undefined` under jiti, silently), the
 * method via a `typeof` check. If either is absent the extension notifies once
 * and no-ops; it never crashes and never touches a non-interactive session.
 *
 * L1: imports only jardopi-core plus the Pi host. L2: registers NO model-facing
 * tool — pure UI chrome. L3: no state, nothing written anywhere.
 */
import * as PiHost from "@earendil-works/pi-coding-agent";
import type {
  CustomEditor,
  ExtensionAPI,
  ExtensionContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import { isStaleContextError } from "../../core/index.ts";
import { type BoxedEditorFactory, makeBoxedEditorClass, PROMPT, resolvePalette } from "./editor.ts";

export const DIAGNOSTIC =
  "jardopi-editor: this Pi build lacks setEditorComponent/CustomEditor — boxed input disabled.";

export interface EditorUi {
  setEditorComponent?: (factory: BoxedEditorFactory | undefined) => void;
  notify?: (message: string, level?: "info" | "warning" | "error") => void;
  theme?: unknown;
}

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
  const EditorClass = makeBoxedEditorClass(Base as typeof CustomEditor);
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

/**
 * Only an interactive TUI owns the shared editor surface. A json/rpc/headless
 * context (a subagent whose stdout is a parent channel) must be left untouched.
 */
function isInteractive(ctx: ExtensionContext): boolean {
  try {
    return ctx.hasUI === true && ctx.mode === "tui";
  } catch (error) {
    // A ctx invalidated by a session replacement throws on any property read;
    // a stale ctx is by definition not interactive, so degrade to a no-op.
    if (isStaleContextError(error)) return false;
    throw error;
  }
}

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    if (!isInteractive(ctx)) return;
    const Base = (PiHost as { CustomEditor?: unknown }).CustomEditor;
    installBoxedEditor(ctx.ui as unknown as EditorUi, Base);
  });
}
