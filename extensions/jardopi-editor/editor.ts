/**
 * jardopi-editor/editor — the boxed prompt editor and its pure renderer.
 *
 * A `CustomEditor` subclass that redraws Pi's default top/bottom-rule input as a
 * rounded box (`╭─╮` / `╰─╯`) with a prompt prefix and a theme-driven interior
 * background. The subclass is produced by {@link makeBoxedEditorClass}, which
 * takes the host's `CustomEditor` as a *parameter* — never a top-level
 * `extends` — so a Pi version that lacks the class can no-op instead of throwing
 * at module load (the silent-`undefined` version-drift hazard). The box drawing
 * itself is the pure {@link renderBox}, testable with no TUI, no host, no real
 * `Editor`.
 */
import type { CustomEditor, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import {
  clampLines,
  FRAME_GLYPHS,
  padTo,
  truncateToWidth,
  visibleWidth,
} from "../../core/index.ts";

/** SGR reset — the base editor emits it, so the interior bg must be re-armed after each one. */
const RESET = "\x1b[0m";

// Rounded frame glyphs, from the one core home (T-345).
const { tl: TL, tr: TR, bl: BL, br: BR, h: H, v: V } = FRAME_GLYPHS.rounded;

/** Prompt prefix drawn on the first content row. */
export const PROMPT = "› ";
/** Inner padding columns between the left border and the prompt/text. */
export const PAD_L = 1;
/** Inner padding columns reserved before the right border. */
export const PAD_R = 1;

/** Theme-resolved styling for the box; every field pre-wraps its own input. */
export interface BoxPalette {
  /** Colorize a frame-glyph run (theme border color). */
  frame: (s: string) => string;
  /** Colorize the prompt prefix (theme accent). */
  prefix: (s: string) => string;
  /** Background ANSI applied across the interior, or `""` to leave it bare. */
  panelBg: string;
}

/** Factory shape Pi's `setEditorComponent` expects (host does not re-export its own type). */
export type BoxedEditorFactory = (
  tui: TUI,
  theme: EditorTheme,
  keybindings: KeybindingsManager,
) => CustomEditor;

/** Construction options carried past the base `CustomEditor` constructor. */
export interface BoxOptions {
  palette: BoxPalette;
  prompt: string;
}

/** Concrete constructor type the subclass factory returns. */
export type BoxedEditorCtor = new (
  tui: TUI,
  theme: EditorTheme,
  keybindings: KeybindingsManager,
  options: BoxOptions,
) => CustomEditor;

/**
 * Resolve a {@link BoxPalette} from the live theme. The border color comes from
 * the per-editor `EditorTheme` (always present in the factory), the accent and
 * interior background from the full {@link Theme} when one is available — both
 * probed defensively, since a color key can differ across Pi versions.
 */
export function resolvePalette(
  theme: Theme | undefined,
  borderColor: (s: string) => string,
): BoxPalette {
  const prefix = (s: string): string => {
    if (theme === undefined) return borderColor(s);
    try {
      return theme.fg("accent", s);
    } catch {
      return borderColor(s);
    }
  };
  let panelBg = "";
  if (theme !== undefined) {
    try {
      panelBg = theme.getBgAnsi("userMessageBg");
    } catch {
      panelBg = "";
    }
  }
  return { frame: borderColor, prefix, panelBg };
}

/** Text width available to the base editor inside the box, for a given total width. */
export function textWidthFor(width: number, prompt: string): number {
  const inner = Math.max(1, width - 2);
  return Math.max(1, inner - PAD_L - PAD_R - visibleWidth(prompt));
}

/** Strip SGR escapes so a line's first *visible* glyph can be inspected (no regex → no control-char lint). */
function stripSgr(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === undefined) break;
    if (ch === "\x1b") {
      while (i < s.length && s[i] !== "m") i++;
      continue;
    }
    out += ch;
  }
  return out;
}

/** A base-editor structural border is a line whose first visible glyph is `─`. */
function isRule(line: string): boolean {
  const bare = stripSgr(line).trimStart();
  return bare.length > 0 && bare[0] === H;
}

/**
 * Split the base editor's `render()` output — `[topRule, ...content, bottomRule,
 * ...autocomplete]` — into its content and autocomplete rows. The bottom rule is
 * the lowest-index rule at or below index 1 (index 0 is always the top rule);
 * everything after it is the autocomplete list.
 */
function splitEditorLines(superLines: readonly string[]): {
  content: string[];
  auto: string[];
} {
  if (superLines.length === 0) return { content: [], auto: [] };
  let bottomIdx = superLines.length - 1;
  for (let i = superLines.length - 1; i >= 1; i--) {
    const line = superLines[i];
    if (line !== undefined && isRule(line)) bottomIdx = i;
  }
  return {
    content: superLines.slice(1, bottomIdx),
    auto: superLines.slice(bottomIdx + 1),
  };
}

/**
 * Draw the rounded box around the base editor's rendered lines. Pure over its
 * inputs. The final lines are clamped to `width` so an over-wide row degrades to
 * a truncated one instead of crashing Pi's renderer (core `clampLines`).
 */
export function renderBox(
  superLines: readonly string[],
  width: number,
  palette: BoxPalette,
  prompt: string,
): string[] {
  const inner = Math.max(1, width - 2);
  const tw = textWidthFor(width, prompt);
  const promptW = visibleWidth(prompt);
  const gap = " ".repeat(promptW);
  const { content, auto } = splitEditorLines(superLines);
  const bg = palette.panelBg;

  // Pad the visible run to the inner width, arm the interior bg across it
  // (re-arming after every RESET the base emits), and wrap it in side borders.
  const dressInterior = (visible: string): string => {
    // Arm the interior bg across the visible run (re-arming after every RESET the
    // base emits), then pad to the inner width — core `padTo` owns the fill math.
    const armed = bg === "" ? visible : bg + visible.replaceAll(RESET, RESET + bg);
    const filled = padTo(armed, inner);
    const body = bg === "" ? filled : filled + RESET;
    return palette.frame(V) + body + palette.frame(V);
  };

  const top = palette.frame(TL + H.repeat(inner) + TR);
  const bot = palette.frame(BL + H.repeat(inner) + BR);

  const rows =
    content.length === 0
      ? [dressInterior(" ".repeat(PAD_L) + palette.prefix(prompt))]
      : content.map((line, i) => {
          const lead = i === 0 ? palette.prefix(prompt) : gap;
          const text = truncateToWidth(line, tw, "", true);
          return dressInterior(" ".repeat(PAD_L) + lead + text);
        });

  // Autocomplete rows live below the box, indented to line up under the text.
  const autoWidth = Math.max(1, width - PAD_L - promptW);
  const autoRows = auto.map(
    (line) => " ".repeat(PAD_L + promptW) + truncateToWidth(line, autoWidth, "", false),
  );

  return clampLines([top, ...rows, bot, ...autoRows], width);
}

/**
 * Build the boxed-editor subclass from the host's `CustomEditor`. Called only
 * after the class is confirmed present (see index.ts), so the `extends` is
 * evaluated lazily and never throws on a host that lacks it.
 */
export function makeBoxedEditorClass(Base: typeof CustomEditor): BoxedEditorCtor {
  return class BoxedEditor extends Base {
    private readonly boxPalette: BoxPalette;
    private readonly boxPrompt: string;

    constructor(
      tui: TUI,
      theme: EditorTheme,
      keybindings: KeybindingsManager,
      options: BoxOptions,
    ) {
      super(tui, theme, keybindings);
      this.boxPalette = options.palette;
      this.boxPrompt = options.prompt;
    }

    override render(width: number): string[] {
      const superLines = super.render(textWidthFor(width, this.boxPrompt));
      return renderBox(superLines, width, this.boxPalette, this.boxPrompt);
    }
  };
}
