import {
  getKeybindings,
  CURSOR_MARKER,
  truncateToWidth,
  visibleWidth,
  type EditorOptions,
  type EditorTheme,
  type RenderContext,
  type TUI,
} from "@synthryn/sypi-tui";
import { formatKeyText } from "./keybinding-hints.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import type { SessionMode } from "../../../core/session-mode.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { FRAME_GLYPHS } from "../../../core/tui/frame.ts";
import { theme } from "../theme/theme.ts";
import { CustomEditor } from "./custom-editor.ts";
import {
  DEFAULT_COMPOSER_PLACEHOLDER,
  normalizeComposerPlaceholder,
} from "../../../core/composer-placeholder.ts";

const { tl: TL, tr: TR, bl: BL, br: BR, h: H, v: V } = FRAME_GLYPHS.rounded;

/** Columns a railed row spends on `"│ "` and `" │"`. */
const RAIL_COLUMNS = 4;
/** Columns between the rail and the text — also the indent for trailing rows. */
const RAIL_PAD = 2;
/**
 * Narrowest width where the frame's own sides still fit: RAIL_COLUMNS of
 * chrome plus one column left for content. Below it, drawing the frame would
 * mean truncating its own verticals away — top and bottom edges with corners
 * but no side walls, a three-sided box rather than a deliberate choice. So
 * the composer renders unframed instead: the frame is either whole or
 * absent, never half-drawn.
 */
const FRAME_MIN_COLUMNS = RAIL_COLUMNS + 1;
const GOAL_ICON = "";
const INVOCATION_PATTERN = /(?:^|[ \t])([/$!][A-Za-z0-9_.:-]+)/gu;

interface InvocationRange {
  readonly start: number;
  readonly end: number;
}

export interface ComposerEditorOptions extends EditorOptions {
  readonly placeholder?: string;
}

function padToWidth(value: string, width: number): string {
  const clipped = truncateToWidth(value, width, "");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function isEditorRule(value: string): boolean {
  const bare = stripAnsi(value).trim();
  return bare.length > 0 && bare.split("").every((character) => character === "─");
}

function getInvocationRanges(text: string): InvocationRange[] {
  const ranges: InvocationRange[] = [];
  for (const match of text.matchAll(INVOCATION_PATTERN)) {
    const token = match[1];
    if (token === undefined || match.index === undefined) continue;
    const start = match.index + match[0].length - token.length;
    ranges.push({ start, end: start + token.length });
  }
  return ranges;
}

function highlightInvocations(text: string, fullText: string, start: number): string {
  if (text === "") return text;

  const end = start + text.length;
  const ranges = getInvocationRanges(fullText).filter(
    (range) => range.start < end && range.end > start,
  );
  if (ranges.length === 0) return text;

  let rendered = "";
  let cursor = 0;
  for (const range of ranges) {
    const highlightStart = Math.max(range.start, start) - start;
    const highlightEnd = Math.min(range.end, end) - start;
    rendered += text.slice(cursor, highlightStart);
    rendered += theme.fg("accent", theme.bold(text.slice(highlightStart, highlightEnd)));
    cursor = highlightEnd;
  }
  return rendered + text.slice(cursor);
}

/** Package-owned composer presentation shared by source, npm, and binary builds. */
export class ComposerEditor extends CustomEditor {
  private readonly composerTheme: NonNullable<EditorTheme["composer"]>;
  private queueActive = false;
  private goal: string | undefined;
  private placeholder: string;
  private sessionMode: SessionMode = "normal";

  constructor(
    tui: TUI,
    editorTheme: EditorTheme,
    keybindings: KeybindingsManager,
    options?: ComposerEditorOptions,
  ) {
    super(tui, editorTheme, keybindings, options);
    this.placeholder =
      normalizeComposerPlaceholder(options?.placeholder) ?? DEFAULT_COMPOSER_PLACEHOLDER;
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

  /** Reflect the authority-owned session mode in the legend's mode-hint slot. */
  setSessionMode(mode: SessionMode): void {
    if (this.sessionMode === mode) return;
    this.sessionMode = mode;
    this.invalidate();
  }

  setGoal(goal: string | undefined): void {
    const normalized =
      goal === undefined
        ? undefined
        : stripAnsi(goal)
            .replace(/[\r\n\t]/gu, " ")
            .replace(/ +/gu, " ")
            .trim() || undefined;
    if (this.goal === normalized) return;
    this.goal = normalized;
    this.invalidate();
  }

  setPlaceholder(placeholder: string): void {
    const normalized = normalizeComposerPlaceholder(placeholder) ?? DEFAULT_COMPOSER_PLACEHOLDER;
    if (this.placeholder === normalized) return;
    this.placeholder = normalized;
    this.tui.requestRender();
  }

  protected override styleText(text: string, fullText: string = text, start = 0): string {
    return highlightInvocations(text, fullText, start);
  }

  override render(width: number, context?: RenderContext): string[] {
    if (width < FRAME_MIN_COLUMNS) {
      // No room for the frame's own sides: fall back to the base editor's
      // plain top/bottom rules (no corners, no verticals, no status/legend)
      // rather than draw a box that would truncate its own walls away.
      const rendered = super.render(width, context).map((line) => this.paint(line, width));
      context?.setBounds?.({ width, height: rendered.length }, this);
      return rendered;
    }

    const inner = Math.max(1, width - RAIL_COLUMNS);
    const lines = super.render(inner, context?.offset(0, RAIL_PAD));
    if (lines.length === 0) return [];

    if (this.getText() === "") {
      const first = lines[0];
      const bodyRow = first !== undefined && isEditorRule(first) ? 1 : 0;
      if (lines[bodyRow] !== undefined) lines[bodyRow] = this.renderPromptStarter(inner);
    }

    // The base editor's own rules become the box edges, which carry the status
    // and the legend. A rule replaced by a scroll indicator is content, not an
    // edge: it stays inside the box so the hidden-line count survives.
    const first = lines[0];
    const start = first !== undefined && isEditorRule(first) ? 1 : 0;
    const bottomRule = this.findBottomRule(lines);
    const body = lines.slice(start, bottomRule === -1 ? lines.length : bottomRule);
    const trailing = bottomRule === -1 ? [] : lines.slice(bottomRule + 1);

    const rendered = [
      this.renderTopEdge(width),
      ...body.map((line) => this.rail(line, inner)),
      this.renderBottomEdge(width),
      ...trailing.map((line) => " ".repeat(RAIL_PAD) + line),
    ].map((line) => this.paint(line, width));
    context?.setBounds?.({ width, height: rendered.length }, this);
    return rendered;
  }

  private findBottomRule(lines: readonly string[]): number {
    for (let index = lines.length - 1; index >= 1; index -= 1) {
      const line = lines[index];
      if (line !== undefined && isEditorRule(line)) return index;
    }
    return -1;
  }

  private renderTopEdge(width: number): string {
    const label =
      this.sessionMode === "plan"
        ? " plan"
        : this.sessionMode === "auto"
          ? " auto"
          : this.queueActive
            ? " follow-up"
            : " prompt";
    const goal =
      this.goal === undefined ? "" : theme.fg("borderAccent", `${GOAL_ICON} ${this.goal}`);
    return this.edge(this.composerTheme.label(label), width, TL, TR, goal);
  }

  private renderBottomEdge(width: number): string {
    const text = this.isShowingAutocomplete()
      ? "tab/click choose  enter/click select  esc close"
      : this.queueActive
        ? "enter steer  alt+enter follow-up"
        : this.sessionMode === "plan"
          ? "plan: read-only  shift+tab auto"
          : this.sessionMode === "auto"
            ? "auto: no prompts  shift+tab normal"
            : this.idleHint(width);
    return this.edge(this.composerTheme.hint(text), width, BL, BR);
  }

  private renderPromptStarter(width: number): string {
    const maxPadding = Math.max(0, Math.floor((width - 1) / 2));
    const paddingX = Math.min(this.getPaddingX(), maxPadding);
    const contentWidth = Math.max(1, width - paddingX * 2);
    const cursor = this.focused ? `${CURSOR_MARKER}\x1b[7m \x1b[0m` : "";
    const available = Math.max(0, contentWidth - visibleWidth(cursor));
    const starter = theme.fg("muted", truncateToWidth(this.placeholder, available, ""));
    return `${" ".repeat(paddingX)}${cursor}${starter}${" ".repeat(
      Math.max(0, contentWidth - visibleWidth(cursor) - visibleWidth(starter)),
    )}${" ".repeat(paddingX)}`;
  }

  /**
   * Idle hint carries the live text-selection binding rather than a literal
   * key so the always-visible composer legend advertises the current escape
   * hatch.
   */
  private idleHint(width: number): string {
    const selectionKey = getKeybindings().getKeys("tui.pointer.textSelection")[0];
    const base = "enter send  ? help";
    const completion =
      width >= 120
        ? `${base}  normal: ask  tab complete  shift+tab modes`
        : width >= 70
          ? `${base}  normal: ask  shift+tab plan`
          : base;
    const selection =
      width < 120 || selectionKey === undefined
        ? ""
        : `  ${formatKeyText(selectionKey)} select text`;
    return visibleWidth(completion + selection) <= Math.max(0, width - 4)
      ? completion + selection
      : base;
  }

  /**
   * One horizontal edge carrying `label`. Padded with a rule when the label
   * fits with breathing room, butted against the corners when it only just
   * fits, truncated when it does not — the label never loses columns to
   * decoration.
   */
  private edge(label: string, width: number, left: string, right: string, rightLabel = ""): string {
    const frame = this.composerTheme.frame;
    const span = Math.max(0, Math.floor(width) - 2);
    if (span === 0) return frame(truncateToWidth(left + right, Math.max(0, width), ""));
    if (rightLabel !== "" && width < 9) {
      return frame(`${left}${H.repeat(span)}${right}`);
    }
    if (rightLabel !== "") {
      const leftWidth = visibleWidth(label);
      const rightWidth = visibleWidth(rightLabel);
      let clippedLeft = label;
      let clippedRight = rightLabel;
      if (leftWidth + rightWidth + 8 > width) {
        const rightBudget = Math.min(rightWidth, Math.max(1, width - 8));
        clippedRight = truncateToWidth(rightLabel, rightBudget, "");
        const remainingLeft = Math.max(0, width - visibleWidth(clippedRight) - 8);
        clippedLeft = truncateToWidth(label, remainingLeft, "");
      }
      const clippedLeftWidth = visibleWidth(clippedLeft);
      const clippedRightWidth = visibleWidth(clippedRight);
      const fill = Math.max(0, width - clippedLeftWidth - clippedRightWidth - 8);
      return `${frame(`${left}${H} `)}${clippedLeft}${frame(
        ` ${H.repeat(fill)} `,
      )}${clippedRight}${frame(` ${H}${right}`)}`;
    }
    if (label === "") return frame(`${left}${H.repeat(span)}${right}`);
    const labelWidth = visibleWidth(label);
    if (labelWidth + 3 <= span) {
      const fill = H.repeat(span - labelWidth - 3);
      return `${frame(`${left}${H} `)}${label} ${frame(`${fill}${right}`)}`;
    }
    if (labelWidth <= span) {
      return `${frame(left)}${label}${frame(`${H.repeat(span - labelWidth)}${right}`)}`;
    }
    return `${frame(left)}${truncateToWidth(label, span, "")}${frame(right)}`;
  }

  private rail(line: string, inner: number): string {
    const frame = this.composerTheme.frame;
    return `${frame(`${V} `)}${padToWidth(line, inner)}${frame(` ${V}`)}`;
  }

  private paint(line: string, width: number): string {
    return theme.surfaceFor("composer", line, width);
  }
}
