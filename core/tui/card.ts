/**
 * jardopi-core/tui/card — the titled/bordered card surface (components
 * tier).
 *
 * The omp-style rounded frame every tool result and board panel renders inside:
 *
 *     ╭─ <title> ───────────────────── <status> ─╮
 *     │ <body line>                               │
 *     ╰─ <hint> ─────────────────────────────────╯
 *
 * Two entry points share one geometry. `frameCard` is the pure builder promoted
 * out of core/card.ts (its call sites pass a pre-composed header string and
 * pre-coloured body); it stays here so those consumers keep working while a
 * later migration moves them. `card` is the structured component: it takes a
 * `StyledText` title, an optional right-aligned `status` marker, `StyledText` body lines, and
 * a footer `hint`, then paints them reset-safe through `renderSpans` and fills
 * the borders to exactly `width` columns. Both floor at pathological widths —
 * the status drops, then the hint drops, then the title truncates — so a border
 * can never wrap and crash the renderer.
 */
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import { FRAME_GLYPHS } from "./frame.ts";
import type { LineBuilder } from "./layout.ts";
import { renderSpans, span, type StyledText, styledWidth } from "./span.ts";

/** The rounded frame glyphs this card draws with (the one home for the chars). */
const R = FRAME_GLYPHS.rounded;

/**
 * omp-style rounded card. `header` and `body` arrive pre-coloured; borders and
 * the optional footer `hint` render dim. Every line is built to exactly
 * `width` columns — the hint drops and the header truncates when width runs
 * out — so a border can never wrap.
 */
export function frameCard(
  header: string,
  body: readonly string[],
  hint: string | undefined,
  width: number,
  fg: Fg,
): string[] {
  const shownHeader = truncateToWidth(header, Math.max(1, width - 6), "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shownHeader));
  const lines = [
    `${fg("dim", `${R.tl}${R.h} `)}${shownHeader} ${fg("dim", `${R.h.repeat(topFill)}${R.tr}`)}`,
  ];
  const inner = Math.max(1, width - 4);
  for (const raw of body) {
    const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
    const pad = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(`${fg("dim", `${R.v} `)}${shown}${pad}${fg("dim", ` ${R.v}`)}`);
  }
  if (hint !== undefined && visibleWidth(hint) <= width - 6) {
    lines.push(
      fg("dim", `${R.bl}${R.h} ${hint} ${R.h.repeat(width - 5 - visibleWidth(hint))}${R.br}`),
    );
  } else {
    lines.push(fg("dim", `${R.bl}${R.h.repeat(Math.max(0, width - 2))}${R.br}`));
  }
  return lines;
}

/** A structured card: styled title, optional status marker, body, footer hint. */
export interface CardSpec {
  /** Header title, painted left. */
  readonly title: StyledText;
  /** Optional status marker, right-aligned on the header rule (drops if it won't fit). */
  readonly status?: StyledText;
  /** Body lines between the borders (each truncates to the inner width). */
  readonly body?: readonly StyledText[];
  /** Footer hint on the bottom rule (drops when width runs out). */
  readonly hint?: string;
  /** Theme colouring function (`theme.fg`, or a test double). */
  readonly fg: Fg;
  /**
   * Opt-in opaque panel background: arms a theme bg across **every** cell of
   * **every** line (borders, padding and body), edge to edge and top to bottom,
   * so the card reads as a solid block over the transcript instead of loose
   * borders floating in chat. Applied last, wrapping each fully-built line — see
   * {@link buildCard}. Only the centered-overlay frame passes it; the plain
   * transcript card leaves it unset so it blends. Zero visible width (pure SGR),
   * so every geometry invariant still holds.
   */
  readonly panelBg?: (line: string) => string;
}

/** Build the top border, placing `status` right-aligned when it fits. */
function buildTop(spec: CardSpec, width: number): string {
  const { fg, title, status } = spec;
  if (status !== undefined) {
    const titleW = styledWidth(title);
    const statusW = styledWidth(status);
    // chrome: "╭─ " (3) + " " before fill + " " after fill + " ─╮" (3) = 8.
    const fill = width - 8 - titleW - statusW;
    if (fill >= 1) {
      return renderSpans(
        [
          span("dim", `${R.tl}${R.h} `),
          title,
          span("dim", ` ${R.h.repeat(fill)} `),
          status,
          span("dim", ` ${R.h}${R.tr}`),
        ],
        fg,
      );
    }
    // Not enough room for a status marker — fall through to a title-only rule.
  }
  const rendered = renderSpans(title, fg);
  const maxTitle = Math.max(1, width - 6);
  const shown =
    styledWidth(title) <= maxTitle ? rendered : truncateToWidth(rendered, maxTitle, "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shown));
  return `${fg("dim", `${R.tl}${R.h} `)}${shown} ${fg("dim", `${R.h.repeat(topFill)}${R.tr}`)}`;
}

/** Render a structured card to exactly `width` columns. */
function buildCard(spec: CardSpec, width: number): string[] {
  const { fg } = spec;
  const w = Math.max(2, width);
  const lines = [buildTop(spec, w)];
  const inner = Math.max(1, w - 4);
  for (const raw of spec.body ?? []) {
    const rendered = renderSpans(raw, fg);
    const shown = styledWidth(raw) <= inner ? rendered : truncateToWidth(rendered, inner, "…");
    const pad = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(`${fg("dim", `${R.v} `)}${shown}${pad}${fg("dim", ` ${R.v}`)}`);
  }
  const { hint } = spec;
  if (hint !== undefined && visibleWidth(hint) <= w - 6) {
    lines.push(fg("dim", `${R.bl}${R.h} ${hint} ${R.h.repeat(w - 5 - visibleWidth(hint))}${R.br}`));
  } else {
    lines.push(fg("dim", `${R.bl}${R.h.repeat(Math.max(0, w - 2))}${R.br}`));
  }
  // Arm the opaque panel bg last, over every fully-built line, so borders,
  // padding and body all sit on one solid block (no-op when unset).
  const { panelBg } = spec;
  return panelBg === undefined ? lines : lines.map(panelBg);
}

/**
 * A titled/bordered card as a `LineBuilder` — mount it through `tuiComponent`
 * or compose it in a `vstack`. Borders auto-fill to the render width; the
 * status marker, then the hint, then the title degrade as width runs out.
 */
export function card(spec: CardSpec): LineBuilder {
  return (width) => buildCard(spec, width);
}
