/**
 * jardopi-editor — a boxed prompt input, in the spirit of archimedes' editor.
 *
 * Rebuilds the input as a rounded box with a prompt prefix and theme-driven
 * colors by subclassing Pi's `CustomEditor` and registering it through
 * `ctx.ui.setEditorComponent`. Both of those APIs are recent, so BOTH are
 * feature-detected at `session_start` — the class via a namespace probe of the
 * host (a named import of a missing export resolves to `undefined` under jiti,
 * silently), the method via a `typeof` check on the UI context. If either is
 * absent the extension emits one startup diagnostic and no-ops; it never
 * crashes and never touches a non-interactive (json/rpc/headless) session.
 *
 * L1: imports only jardopi-core plus the Pi host. L2: registers NO model-facing
 * tool — this is pure UI chrome. L3: no state, nothing written anywhere.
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

/** Shown once when the running Pi lacks the editor-swap surface. */
export const DIAGNOSTIC =
  "jardopi-editor: this Pi build lacks setEditorComponent/CustomEditor — boxed input disabled.";

/** The slice of the UI context this extension probes and drives. */
export interface EditorUi {
  setEditorComponent?: (factory: BoxedEditorFactory | undefined) => void;
  notify?: (message: string, level?: "info" | "warning" | "error") => void;
  theme?: unknown;
}

/** Narrow an unknown `ui.theme` to a usable {@link Theme}, or `undefined`. */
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

/**
 * Feature-detect BOTH `ui.setEditorComponent` and the host's `CustomEditor`
 * class; when either is missing, notify once and no-op. Returns whether the
 * boxed editor was installed. Pure over its inputs so a test drives it with
 * fakes — no harness UI surface required.
 */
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
