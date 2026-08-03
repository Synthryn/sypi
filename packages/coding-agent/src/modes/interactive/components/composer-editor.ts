import {
  truncateToWidth,
  visibleWidth,
  type EditorOptions,
  type EditorTheme,
  type RenderContext,
  type TUI,
} from "@synthryn/sypi-tui";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import { theme } from "../theme/theme.ts";
import { CustomEditor } from "./custom-editor.ts";

function stripEscapeSequences(value: string): string {
  let result = "";
  let inEscape = false;
  for (const character of value) {
    if (inEscape) {
      if (character === "m") inEscape = false;
      continue;
    }
    if (character === "\x1b") {
      inEscape = true;
      continue;
    }
    result += character;
  }
  return result;
}

function padToWidth(value: string, width: number): string {
  const clipped = truncateToWidth(value, width, "");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function isEditorRule(value: string): boolean {
  const bare = stripEscapeSequences(value).trim();
  return bare.length > 0 && bare.split("").every((character) => character === "─");
}

/** Package-owned composer presentation shared by source, npm, and binary builds. */
export class ComposerEditor extends CustomEditor {
  private readonly composerTheme: NonNullable<EditorTheme["composer"]>;
  private queueActive = false;
  private planMode = false;

  constructor(
    tui: TUI,
    editorTheme: EditorTheme,
    keybindings: KeybindingsManager,
    options?: EditorOptions,
  ) {
    super(tui, editorTheme, keybindings, options);
    this.composerTheme = editorTheme.composer ?? {
      frame: editorTheme.borderColor,
      label: editorTheme.borderColor,
      hint: editorTheme.borderColor,
    };
  }

  setQueueActive(active: boolean): void {
    if (this.queueActive === active) return;
    this.queueActive = active;
    this.invalidate();
  }

  /** Reflect plan (read-only) mode in the legend's mode-hint slot. */
  setPlanMode(planMode: boolean): void {
    if (this.planMode === planMode) return;
    this.planMode = planMode;
    this.invalidate();
  }

  override render(width: number, context?: RenderContext): string[] {
    const lines = super.render(width, context);
    const bottomRule = this.findBottomRule(lines);
    if (bottomRule === -1) return lines.map((line) => this.paint(line, width));

    const state = this.focused ? "active" : "inactive";
    const header = this.renderHeader(width, state);
    const legend = this.renderLegend(width);
    return [header, ...lines.slice(1, bottomRule), legend, ...lines.slice(bottomRule + 1)].map(
      (line) => this.paint(line, width),
    );
  }

  private findBottomRule(lines: readonly string[]): number {
    for (let index = lines.length - 1; index >= 1; index -= 1) {
      const line = lines[index];
      if (line !== undefined && isEditorRule(line)) return index;
    }
    return -1;
  }

  private renderHeader(width: number, state: "active" | "inactive"): string {
    const status = state === "active" ? "input active" : "input inactive";
    const prefix = this.composerTheme.label("sypi");
    const suffix = this.composerTheme.hint(` ${status}`);
    return this.composerTheme.frame(padToWidth(prefix + suffix, width));
  }

  private renderLegend(width: number): string {
    const text = this.isShowingAutocomplete()
      ? "tab choose  enter use  esc cancel"
      : this.queueActive
        ? "enter steer  alt+enter follow-up"
        : this.planMode
          ? "plan: read-only  shift+tab normal"
          : "enter send  / palette  tab complete  shift+tab plan";
    return this.composerTheme.hint(padToWidth(text, width));
  }

  private paint(line: string, width: number): string {
    return theme.surfaceFor("composer", line, width);
  }
}
